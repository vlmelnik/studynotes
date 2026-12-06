'use strict';
// Google Drive sync in the web build: two browsers (memory platforms behind
// api-local) and the desktop engine share one fake Drive, so the web wiring
// is checked against the same Drive layout and three-way rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createMemoryPlatform } = require('../../../src/platform/memory');
const { setLibUrlResolver } = require('../../../src/shared/lib-url');
const { syncLibrary: desktopSync } = require('../../../src/main/sync');
const { DriveRemote: DesktopRemote } = require('../../../src/main/drive');
const { FakeDriveApi } = require('../../fake-drive-api');

const TOKEN = 'web-access-token';
const blobUrlApi = { createObjectURL: () => 'blob:test', revokeObjectURL() {} };

function fakeTokens() {
  return {
    signedIn: false,
    async signIn() { this.signedIn = true; return TOKEN; },
    async getAccessToken() {
      if (!this.signedIn) throw Object.assign(new Error('Not signed in to Google'), { code: 'NOT_SIGNED_IN' });
      return TOKEN;
    },
    restore() { this.signedIn = true; },
    setHint(email) { this.hint = email; },
    signOut() { this.signedIn = false; },
  };
}

async function browser(drive, { googleClientId = 'web-client.apps.googleusercontent.com', state = createMemoryPlatform() } = {}) {
  const { createLocalApi } = await import('../../../src/renderer/api-local.js');
  let ms = 0;
  const platform = createMemoryPlatform({ now: () => 1_700_000_000_000 + ++ms });
  const tokens = fakeTokens();
  const statuses = [];
  const local = await createLocalApi({
    platform, stateFs: state.fs, blobUrlApi, googleClientId, googleTokens: tokens, driveFetch: drive.fetch,
  });
  local.api.onCloudStatus((st) => statuses.push(st));
  return { ...local, platform, state, tokens, statuses };
}

async function pageText(api, rel) {
  const nb = await api.readNotebook(rel);
  const pages = await api.readPages(rel);
  return pages[nb.pages[0].id].texts.map((t) => t.text);
}

const text = (s) => ({ strokes: [], items: [], texts: [{ id: 't1', x: 10, y: 10, w: 100, h: 20, text: s }] });

test.afterEach(() => setLibUrlResolver(null));

test('without a client id the web build has no Drive sync', async () => {
  const drive = new FakeDriveApi();
  const b = await browser(drive, { googleClientId: '' });
  try {
    assert.equal((await b.api.info()).capabilities.driveSync, false);
    assert.equal((await b.api.cloudInfo()).configured, false);
    await assert.rejects(b.api.cloudSignIn(), /not supported/);
    assert.equal(b.cloud, null);
  } finally { b.dispose(); }
});

test('two browsers sync a notebook through Drive with the desktop folder layout', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  const b = await browser(drive);
  try {
    assert.equal((await a.api.info()).capabilities.driveSync, true);
    const before = await a.api.cloudInfo();
    assert.equal(before.account, null);
    assert.equal(before.ownClientSupported, false);

    const signedIn = await a.api.cloudSignIn();
    assert.deepEqual(signedIn.account, { email: 'student@example.com', name: 'Test Student' });
    assert.equal(a.tokens.hint, 'student@example.com');
    await b.api.cloudSignIn();

    // A writes a notebook and syncs; B receives it.
    const rel = await a.api.createNotebook('', { title: 'Physics', paper: 'lined', pageCount: 1 });
    const nb = await a.api.readNotebook(rel);
    await a.api.writePage(rel, nb.pages[0].id, text('from A'));
    const up = await a.api.cloudSync();
    assert.ok(up.uploaded >= 2, JSON.stringify(up));
    assert.deepEqual(up.errors, []);
    const down = await b.api.cloudSync();
    assert.ok(down.downloaded >= 2, JSON.stringify(down));
    assert.deepEqual((await b.api.list('')).notebooks.map((n) => n.path), [rel]);
    assert.deepEqual(await pageText(b.api, rel), ['from A']);
    assert.equal(b.statuses.at(-1).state, 'idle');

    // B edits, A gets the change: only the changed side wins.
    await b.api.writePage(rel, nb.pages[0].id, text('edited on B'));
    const r = await b.api.cloudSync();
    assert.equal(r.uploaded, 1, JSON.stringify(r));
    await a.api.cloudSync();
    assert.deepEqual(await pageText(a.api, rel), ['edited on B']);

    // Same Drive layout as the desktop; the web never creates PDF/ or Backups/.
    const folders = drive.live().filter((f) => f.mimeType === 'application/vnd.google-apps.folder').map((f) => drive.folderPath(f.id)).sort();
    assert.deepEqual(folders, ['StudyNotes Library', 'StudyNotes Library/Sync data (do not edit)', `StudyNotes Library/Sync data (do not edit)/${rel}`, `StudyNotes Library/Sync data (do not edit)/${rel}/pages`].sort());
    const page = drive.byPath(`${rel}/pages/${nb.pages[0].id}.json`);
    assert.ok(page, 'page file stored under its library path');
    assert.equal(page.appProperties.snRole, 'sync');

    // The desktop engine reads the same files.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-web-sync-'));
    try {
      const remote = new DesktopRemote({ auth: { async getAccessToken() { return 'desktop'; } }, fetch: drive.fetch, state: {}, sleep: async () => {} });
      const res = await desktopSync({ root, remote, statePath: path.join(root, '.sync-state.json') });
      assert.deepEqual(res.errors, []);
      const desk = JSON.parse(fs.readFileSync(path.join(root, rel, 'pages', nb.pages[0].id + '.json'), 'utf8'));
      assert.equal(desk.texts[0].text, 'edited on B');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }

    // Tokens are never stored: only the account label and the sync state.
    for (const dev of [a, b]) {
      const files = (await dev.state.fs.list('')).map((e) => e.name).sort();
      assert.deepEqual(files, ['drive-account.json', 'drive-sync-state.json']);
      for (const f of files) assert.ok(!(await dev.state.fs.readText(f)).includes(TOKEN), f);
    }
  } finally { a.dispose(); b.dispose(); }
});

test('an open notebook only uploads; changes from the other browser wait until it is closed', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  const b = await browser(drive);
  try {
    await a.api.cloudSignIn();
    await b.api.cloudSignIn();
    const rel = await a.api.createNotebook('', { title: 'Open', paper: 'lined', pageCount: 1 });
    const pageId = (await a.api.readNotebook(rel)).pages[0].id;
    await a.api.writePage(rel, pageId, text('v1'));
    await a.api.cloudSync();
    await b.api.cloudSync();
    await b.api.writePage(rel, pageId, text('v2 from B'));
    await b.api.cloudSync();

    await a.api.cloudOpenNotebooks([rel]);
    const r = await a.api.cloudSync();
    assert.equal(r.deferred, 1);
    assert.deepEqual(await pageText(a.api, rel), ['v1']);
    assert.match(a.statuses.at(-1).message, /other device/);
    assert.deepEqual(await a.api.cleanupPages(rel), [], 'page cleanup still works when no sync runs');

    await a.api.cloudOpenNotebooks([]);
    await a.api.cloudSync();
    assert.deepEqual(await pageText(a.api, rel), ['v2 from B']);
  } finally { a.dispose(); b.dispose(); }
});

test('the account survives a reload, an expired sign-in asks for a click, sign-out forgets everything', async () => {
  const drive = new FakeDriveApi();
  const state = createMemoryPlatform();
  const first = await browser(drive, { state });
  await first.api.cloudSignIn();
  await first.api.createNotebook('', { title: 'Kept', paper: 'lined', pageCount: 1 });
  await first.api.cloudSync();
  first.dispose();

  // reload: same app state, new page (no token in memory)
  const again = await browser(drive, { state });
  try {
    assert.equal(again.tokens.signedIn, true, 'remembered account restored into the token provider');
    const info = await again.api.cloudInfo();
    assert.equal(info.account.email, 'student@example.com');
    assert.equal(info.status.state, 'idle');

    again.tokens.getAccessToken = async () => { throw Object.assign(new Error('expired'), { code: 'NOT_SIGNED_IN' }); };
    assert.equal(await again.api.cloudSync(), null);
    assert.equal(again.statuses.at(-1).state, 'warning');
    assert.match(again.statuses.at(-1).message, /click Sync now/);

    await again.api.cloudSignOut();
    assert.equal((await again.api.cloudInfo()).account, null);
    assert.equal(again.tokens.signedIn, false);
    assert.deepEqual((await state.fs.list('')).map((e) => e.name), []);
    assert.equal(await again.api.cloudSync(), null, 'no sync while signed out');
  } finally { again.dispose(); }
});

test('the automatic-sync switch is saved in settings and only Drive sync settings apply', async () => {
  const drive = new FakeDriveApi();
  const b = await browser(drive);
  try {
    await b.api.cloudSignIn();
    assert.equal(b.cloud.timer !== null, true, 'automatic sync starts after sign-in');
    const info = await b.api.cloudConfigure({ clientId: 'ignored', clientSecret: 'ignored', auto: false });
    assert.equal(info.auto, false);
    assert.equal(b.cloud.timer, null);
    assert.deepEqual((await b.api.info()).settings.drive, { auto: false });
  } finally { b.dispose(); }
});
