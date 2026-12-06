'use strict';
// The environment-neutral Drive client (src/core/drive.js) with byte sources,
// as the web build uses it.
const test = require('node:test');
const assert = require('node:assert/strict');
const { DriveRemote } = require('../../../src/core/drive');
const { FakeDriveApi } = require('../../fake-drive-api');

const BIG = 5 * 1024 * 1024 + 1; // just over the multipart limit: resumable upload

function setup({ fetch } = {}) {
  const drive = new FakeDriveApi();
  const sleeps = [];
  const auth = { fail: null, async getAccessToken() { if (this.fail) throw Object.assign(new Error(this.fail), { code: this.fail }); return 'T'; } };
  const remote = new DriveRemote({ auth, fetch: fetch ? fetch(drive) : drive.fetch, state: {}, roles: ['sync'], redirect: 'follow', sleep: async (ms) => { sleeps.push(ms); } });
  return { drive, auth, remote, sleeps };
}

test('a resumable upload stops at once when the sign-in is gone (no backoff, no resume query)', async () => {
  for (const code of ['NOT_SIGNED_IN', 'AUTH_POPUP_BLOCKED', 'AUTH_CANCELLED', 'AUTH_SIGN_IN_REQUIRED']) {
    const { drive, auth, remote, sleeps } = setup();
    await remote.init();
    const fetch = drive.fetch;
    drive.fetch = async (url, o) => {
      const res = await fetch(url, o);
      if (/uploadType=resumable/.test(url)) auth.fail = code; // token gone after the session opened
      return res;
    };
    remote.fetch = drive.fetch;
    await assert.rejects(remote.upload('Big/source.pdf', new Uint8Array(BIG)), { code });
    assert.deepEqual(sleeps, [], code);
    assert.equal(drive.calls.filter((c) => c.startsWith('PUT')).length, 0, code);
  }
});

test('a resumable upload stops at once when access was revoked (401 after a forced renewal)', async () => {
  let session = false;
  const { remote, sleeps, drive } = setup({
    fetch: (d) => async (url, o) => {
      if (session && new URL(url).host === 'upload.session') {
        return new Response('{"error":{"message":"revoked"}}', { status: 401, headers: { 'content-type': 'application/json' } });
      }
      if (/uploadType=resumable/.test(url)) session = true;
      return d.fetch(url, o);
    },
  });
  await assert.rejects(remote.upload('Big/source.pdf', new Uint8Array(BIG)), { code: 'AUTH_REVOKED' });
  assert.deepEqual(sleeps, []);
  assert.equal(drive.live().filter((f) => f.bytes).length, 0);
});

test('the web flavour creates only the sync area and uploads bytes', async () => {
  const { drive, remote } = setup();
  const res = await remote.upload('Notes/notebook.json', new TextEncoder().encode('{"pages":[]}'));
  assert.ok(res.id && res.md5);
  assert.deepEqual(drive.live().filter((f) => !f.bytes).map((f) => f.name).sort(), ['Notes', 'StudyNotes Library', 'Sync data (do not edit)']);
  assert.deepEqual(new TextDecoder().decode(await remote.download(res.id)), '{"pages":[]}');
});
