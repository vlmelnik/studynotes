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
    calls: [],
    async getAccessToken(opts = {}) {
      this.calls.push(opts);
      if (!this.signedIn) throw Object.assign(new Error('Not signed in to Google'), { code: 'NOT_SIGNED_IN' });
      return TOKEN;
    },
    restore() { this.signedIn = true; },
    setHint(email) { this.hint = email; },
    signOut() { this.signedIn = false; },
  };
}

function memoryLibrary() {
  let ms = 0;
  return createMemoryPlatform({ now: () => 1_700_000_000_000 + ++ms });
}

async function browser(drive, {
  googleClientId = 'web-client.apps.googleusercontent.com', state = createMemoryPlatform(), platform = memoryLibrary(),
  fetch = drive.fetch, tokens = fakeTokens(),
} = {}) {
  const { createLocalApi } = await import('../../../src/renderer/api-local.js');
  const statuses = [];
  const local = await createLocalApi({
    platform, stateFs: state.fs, blobUrlApi, googleClientId, googleTokens: tokens, driveFetch: fetch,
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

// ---------------------------------------------------------------- review fixes

const FOLDER = 'application/vnd.google-apps.folder';
const authErr = (code) => Object.assign(new Error(code), { code });
const unauthorized = () => new Response('{"error":{"message":"Invalid Credentials"}}', { status: 401, headers: { 'content-type': 'application/json' } });
const tick = () => new Promise((r) => setImmediate(r));

async function walk(fs, dir = '') {
  const out = [];
  for (const e of await fs.list(dir)) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.dir) out.push(...await walk(fs, rel));
    else out.push(rel);
  }
  return out;
}
const syncedFiles = async (platform) => (await walk(platform.fs)).filter((p) => !p.split('/').some((s) => s.startsWith('.')));
const drivePaths = (drive) => drive.live().filter((f) => f.mimeType !== FOLDER && f.appProperties.snRole === 'sync').map((f) => drive.pathOf(f));

test('desktop → web → desktop: the web syncs the library and leaves PDF/ and Backups/ alone', async () => {
  const drive = new FakeDriveApi();
  const maker = await browser(drive, { googleClientId: '' });
  const rel = await maker.api.createNotebook('', { title: 'Desk', paper: 'lined', pageCount: 1 });
  const pageId = (await maker.api.readNotebook(rel)).pages[0].id;
  await maker.api.writePage(rel, pageId, text('from desktop'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-web-desk-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-web-desk-state-'));
  try {
    for (const rel2 of await syncedFiles(maker.platform)) {
      fs.mkdirSync(path.join(root, path.dirname(rel2)), { recursive: true });
      fs.writeFileSync(path.join(root, rel2), await maker.platform.fs.readFile(rel2));
    }
    maker.dispose();
    const desk = new DesktopRemote({ auth: { async getAccessToken() { return 'desktop'; } }, fetch: drive.fetch, state: {}, sleep: async () => {} });
    const deskSync = () => desktopSync({ root, remote: desk, statePath: path.join(stateDir, 'state.json') });
    assert.deepEqual((await deskSync()).errors, []);
    const pdf = await desk.putOutput('pdf', `${rel}.pdf`, Buffer.from('%PDF-1.4 desktop'));
    const backup = await desk.putOutput('backups', `${rel}.studynotes`, Buffer.from('backup'));
    const outputs = () => [pdf.id, backup.id].map((id) => { const f = drive.files.get(id); return [f.trashed, f.modifiedTime, f.bytes.toString()]; });
    const before = outputs();

    const web = await browser(drive);
    try {
      await web.api.cloudSignIn();
      assert.deepEqual((await web.api.cloudSync()).errors, []);
      assert.deepEqual(await pageText(web.api, rel), ['from desktop']);
      assert.ok(!(await walk(web.platform.fs)).some((p) => /\.(pdf|studynotes)$/.test(p)), 'desktop outputs never come down');
      await web.api.writePage(rel, pageId, text('edited on the web'));
      assert.equal((await web.api.cloudSync()).uploaded, 1);
    } finally { web.dispose(); }

    assert.deepEqual((await deskSync()).errors, []);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, rel, 'pages', pageId + '.json'), 'utf8')).texts[0].text, 'edited on the web');
    assert.deepEqual(outputs(), before, 'PDF and backup untouched');
    for (const name of ['PDF', 'Backups']) {
      assert.equal(drive.live().filter((f) => f.mimeType === FOLDER && f.name === name).length, 1, name);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('edits on both browsers keep both versions (Drive conflict copy)', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  const b = await browser(drive);
  try {
    await a.api.cloudSignIn();
    await b.api.cloudSignIn();
    const rel = await a.api.createNotebook('', { title: 'Both', paper: 'lined', pageCount: 1 });
    const pageId = (await a.api.readNotebook(rel)).pages[0].id;
    await a.api.writePage(rel, pageId, text('base'));
    await a.api.cloudSync();
    await b.api.cloudSync();
    await a.api.writePage(rel, pageId, text('A version'));
    await b.api.writePage(rel, pageId, text('B version'));
    await a.api.cloudSync();
    const r = await b.api.cloudSync();
    assert.deepEqual(r.conflicts, [`${rel}/pages/${pageId}.json`]);
    assert.deepEqual(await pageText(b.api, rel), ['B version']);
    const copies = async (dev) => (await dev.platform.fs.list(`${rel}/pages`)).map((e) => e.name).filter((n) => n.includes('(Drive conflict'));
    const [copy] = await copies(b);
    assert.ok(copy, 'conflict copy next to the page');
    assert.match(await b.platform.fs.readText(`${rel}/pages/${copy}`), /A version/);
    await a.api.cloudSync();
    assert.deepEqual(await pageText(a.api, rel), ['B version']);
    assert.deepEqual(await copies(a), [copy]);
  } finally { a.dispose(); b.dispose(); }
});

test('a read-only tab with a client id has no Drive sync and sends no Drive request', async () => {
  const drive = new FakeDriveApi();
  let requests = 0;
  const platform = memoryLibrary();
  platform.readOnly = true;
  const ro = await browser(drive, { platform, fetch: (...a) => { requests++; return drive.fetch(...a); } });
  try {
    assert.equal((await ro.api.info()).capabilities.driveSync, false);
    assert.equal(ro.cloud, null);
    await assert.rejects(ro.api.cloudSync(), /not supported/);
    await assert.rejects(ro.api.cloudSignIn(), /not supported/);
    assert.equal(requests, 0);
  } finally { ro.dispose(); }
});

test('after a reload with the library kept, newer Drive data comes down and is never overwritten', async () => {
  const drive = new FakeDriveApi();
  const platform = memoryLibrary();
  const state = createMemoryPlatform();
  const a = await browser(drive, { platform, state });
  await a.api.cloudSignIn();
  const rel = await a.api.createNotebook('', { title: 'Reload', paper: 'lined', pageCount: 1 });
  const pageId = (await a.api.readNotebook(rel)).pages[0].id;
  await a.api.writePage(rel, pageId, text('v1'));
  await a.api.cloudSync();
  a.dispose();

  const b = await browser(drive);
  try {
    await b.api.cloudSignIn();
    await b.api.cloudSync();
    await b.api.writePage(rel, pageId, text('v2 newer'));
    await b.api.cloudSync();
  } finally { b.dispose(); }

  const again = await browser(drive, { platform, state }); // same IndexedDB contents
  try {
    const r = await again.api.cloudSync();
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.conflicts, []);
    assert.equal(r.uploaded, 0);
    assert.ok(r.downloaded >= 1);
    assert.deepEqual(await pageText(again.api, rel), ['v2 newer']);
    assert.match(drive.byPath(`${rel}/pages/${pageId}.json`).bytes.toString(), /v2 newer/);
  } finally { again.dispose(); }
});

test('a token that runs out mid-sync keeps a checkpoint; the next sync resumes cleanly', async () => {
  const drive = new FakeDriveApi();
  const tokens = fakeTokens();
  let uploadsLeft = Infinity; // the token runs out after this many uploads
  const get = tokens.getAccessToken;
  tokens.getAccessToken = async function (o) {
    if (uploadsLeft <= 0) throw authErr('NOT_SIGNED_IN');
    return get.call(this, o);
  };
  const fetch = async (url, o) => {
    const res = await drive.fetch(url, o);
    if (/uploadType=multipart/.test(url)) uploadsLeft--;
    return res;
  };
  const a = await browser(drive, { tokens, fetch });
  const b = await browser(drive);
  try {
    await a.api.cloudSignIn();
    const rel = await a.api.createNotebook('', { title: 'Long', paper: 'lined', pageCount: 4 });
    for (const [i, p] of (await a.api.readNotebook(rel)).pages.entries()) await a.api.writePage(rel, p.id, text(`page ${i}`));
    const total = (await syncedFiles(a.platform)).length;

    uploadsLeft = 2;
    assert.equal(await a.api.cloudSync(), null);
    assert.equal(a.statuses.at(-1).state, 'warning');
    const saved = Object.keys(JSON.parse(await a.state.fs.readText('drive-sync-state.json')).files).length;
    assert.equal(saved, 2, `checkpoint keeps ${saved} of ${total}`);

    uploadsLeft = Infinity;
    const r = await a.api.cloudSync();
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.conflicts, []);
    assert.equal(r.uploaded, total - saved, 'files from the checkpoint are not sent again');
    const paths = drivePaths(drive);
    assert.equal(paths.length, total);
    assert.equal(new Set(paths).size, paths.length, 'no duplicate Drive files');

    await b.api.cloudSignIn();
    await b.api.cloudSync();
    assert.deepEqual((await syncedFiles(b.platform)).sort(), (await syncedFiles(a.platform)).sort());
  } finally { a.dispose(); b.dispose(); }
});

test('a 401 renews the token once with force and the sync goes on', async () => {
  const drive = new FakeDriveApi();
  let fail = 0;
  const a = await browser(drive, { fetch: (url, o) => (fail-- > 0 ? unauthorized() : drive.fetch(url, o)) });
  try {
    await a.api.cloudSignIn();
    await a.api.createNotebook('', { title: 'Retry', paper: 'lined', pageCount: 1 });
    fail = 1;
    const r = await a.api.cloudSync();
    assert.deepEqual(r.errors, []);
    assert.ok(a.tokens.calls.some((c) => c.force === true && c.allowPrompt === true), JSON.stringify(a.tokens.calls));
  } finally { a.dispose(); }
});

test('revoked access signs the browser out so Settings offers sign-in again', async () => {
  const drive = new FakeDriveApi();
  let revoked = false;
  const a = await browser(drive, { fetch: (url, o) => (revoked ? unauthorized() : drive.fetch(url, o)) });
  try {
    await a.api.cloudSignIn();
    assert.notEqual(a.cloud.timer, null);
    revoked = true;
    assert.equal(await a.api.cloudSync(), null);
    const last = a.statuses.at(-1);
    assert.equal(last.state, 'error');
    assert.match(last.message, /sign in to Google again/);
    assert.equal((await a.api.cloudInfo()).account, null);
    assert.equal(a.cloud.timer, null, 'no automatic sync loop');
    assert.equal(a.tokens.signedIn, false);
    assert.ok(!(await a.state.fs.list('')).some((e) => e.name === 'drive-account.json'));
  } finally { a.dispose(); }
});

test('background syncs never allow a Google prompt; a clicked sync does; a blocked pop-up is a warning', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  try {
    await a.api.cloudSignIn();
    a.tokens.calls.length = 0;
    await a.api.cloudSync({ background: true });
    assert.ok(a.tokens.calls.length > 0 && a.tokens.calls.every((c) => c.allowPrompt === false), JSON.stringify(a.tokens.calls));
    a.tokens.calls.length = 0;
    await a.api.cloudSync();
    assert.ok(a.tokens.calls.length > 0 && a.tokens.calls.every((c) => c.allowPrompt === true), JSON.stringify(a.tokens.calls));

    a.tokens.getAccessToken = async () => { throw Object.assign(new Error('The Google sign-in window was blocked.'), { code: 'AUTH_POPUP_BLOCKED' }); };
    assert.equal(await a.api.cloudSync(), null);
    assert.equal(a.statuses.at(-1).state, 'warning');
    assert.match(a.statuses.at(-1).message, /blocked/);
    assert.equal((await a.api.cloudInfo()).account.email, 'student@example.com');
  } finally { a.dispose(); }
});

test('signing out during a sync stops it: no state written afterwards, status stays off', async () => {
  const drive = new FakeDriveApi();
  let hold = false;
  let release = null;
  const a = await browser(drive, {
    fetch: async (url, o) => {
      if (hold && /uploadType=multipart/.test(url)) { hold = false; await new Promise((r) => { release = r; }); }
      return drive.fetch(url, o);
    },
  });
  let changed = 0;
  a.api.onLibraryChanged(() => changed++);
  try {
    await a.api.cloudSignIn();
    const rel = await a.api.createNotebook('', { title: 'Leaving', paper: 'lined', pageCount: 2 });
    hold = true;
    const syncing = a.api.cloudSync();
    while (!release) await tick();
    const leaving = a.api.cloudSignOut();
    await tick();
    release();
    const [result] = await Promise.all([syncing, leaving]);
    assert.equal(result, null);
    assert.deepEqual((await a.state.fs.list('')).map((e) => e.name), [], 'no sync state or account left behind');
    assert.equal(a.statuses.at(-1).state, 'off');
    assert.equal((await a.api.cloudInfo()).account, null);
    assert.equal(changed, 0);

    // Signing in again starts from a clean state and removes nothing.
    await a.api.trash(rel);
    await a.api.cloudSignIn();
    const r = await a.api.cloudSync();
    assert.deepEqual(r.errors, []);
    assert.equal(r.deletedRemote, 0);
    assert.equal(r.deletedLocal, 0);
  } finally { a.dispose(); }
});

test('signing out while the Drive listing is in flight deletes and writes no local file', async () => {
  const drive = new FakeDriveApi();
  let hold = false;
  let release = null;
  const listing = (url) => /\/drive\/v3\/files\?/.test(url) && decodeURIComponent(url).includes("value='sync'") && decodeURIComponent(url).includes('snLib');
  const a = await browser(drive, {
    fetch: async (url, o) => {
      if (hold && listing(url)) { hold = false; await new Promise((r) => { release = r; }); }
      return drive.fetch(url, o);
    },
  });
  const b = await browser(drive);
  try {
    await a.api.cloudSignIn();
    await b.api.cloudSignIn();
    const rel = await a.api.createNotebook('', { title: 'Kept here', paper: 'lined', pageCount: 2 });
    await a.api.createNotebook('', { title: 'Other', paper: 'lined', pageCount: 1 });
    await a.api.cloudSync();
    await b.api.cloudSync();
    await b.api.trash(rel); // deleted on the other browser: A would plan trashLocal for every file
    const gone = await b.api.cloudSync();
    assert.ok(gone && gone.deletedRemote >= 1, JSON.stringify(gone));
    const before = await syncedFiles(a.platform);
    let writes = 0;
    for (const m of ['writeAtomic', 'removeFile', 'removeEmptyDir', 'rename', 'remove', 'mkdirp']) {
      const orig = a.platform.fs[m];
      a.platform.fs[m] = (...args) => { writes++; return orig(...args); };
    }

    hold = true;
    const syncing = a.api.cloudSync();
    while (!release) await tick();
    const leaving = a.api.cloudSignOut();
    await tick();
    release();
    const [result] = await Promise.all([syncing, leaving]);
    assert.equal(result, null);
    assert.deepEqual(await syncedFiles(a.platform), before, 'no local file deleted');
    assert.equal(writes, 0, 'nothing written to the library after sign-out');
    assert.deepEqual((await a.state.fs.list('')).map((e) => e.name), []);
  } finally { a.dispose(); b.dispose(); }
});

test('when Google wants a real sign-in, the browser signs out and the next sign-in records the chosen account', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  try {
    await a.api.cloudSignIn();
    const ownGet = a.tokens.getAccessToken;
    a.tokens.getAccessToken = async () => { throw Object.assign(new Error('Sign in to Google again'), { code: 'AUTH_SIGN_IN_REQUIRED' }); };
    assert.equal(await a.api.cloudSync(), null);
    assert.equal(a.statuses.at(-1).state, 'error');
    assert.match(a.statuses.at(-1).message, /sign in to Google again/);
    assert.equal((await a.api.cloudInfo()).account, null, 'Settings offers sign-in');
    assert.equal(a.cloud.timer, null);

    a.tokens.getAccessToken = ownGet;
    drive.user = { emailAddress: 'other@example.com', displayName: 'Other Student' };
    const { account } = await a.api.cloudSignIn();
    assert.equal(account.email, 'other@example.com');
    assert.equal((await a.api.cloudInfo()).account.email, 'other@example.com');
    assert.equal(JSON.parse(await a.state.fs.readText('drive-account.json')).email, 'other@example.com');
  } finally { a.dispose(); }
});

test('dispose signs the token provider out', async () => {
  const drive = new FakeDriveApi();
  const a = await browser(drive);
  await a.api.cloudSignIn();
  a.dispose();
  assert.equal(a.tokens.signedIn, false);
});
