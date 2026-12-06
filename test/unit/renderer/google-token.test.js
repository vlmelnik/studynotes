'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const load = () => import('../../../src/renderer/google-token.js');

// Fake google.accounts.oauth2: every requestAccessToken() call is recorded and
// answered by the next scripted reply (a token response, a response with
// `error`, or { popup: type } for the error callback).
function fakeGis(replies = []) {
  const gis = { loads: 0, inits: [], requests: [], replies };
  gis.load = async () => {
    gis.loads++;
    return {
      initTokenClient(cfg) {
        gis.inits.push(cfg);
        return {
          requestAccessToken(opts) {
            gis.requests.push(opts);
            const reply = gis.replies.shift() || { access_token: 'tok' + gis.requests.length, expires_in: 3600, scope: SCOPE };
            if (reply.hang) return;
            queueMicrotask(() => (reply.popup ? cfg.error_callback({ type: reply.popup }) : cfg.callback(reply)));
          },
        };
      },
    };
  };
  return gis;
}

function setup(replies, opts = {}) {
  const gis = fakeGis(replies);
  const clock = { t: 1_000_000 };
  return load().then(({ createGisTokenProvider }) => ({
    gis,
    clock,
    tokens: createGisTokenProvider({ clientId: 'web-client', loadGis: gis.load, now: () => clock.t, canPrompt: () => true, ...opts }),
  }));
}

test('GIS loads only when sign-in starts; sign-in asks for drive.file with an account chooser', async () => {
  const { gis, tokens } = await setup();
  assert.equal(gis.loads, 0, 'creating the provider must not load Google');
  await assert.rejects(tokens.getAccessToken(), { code: 'NOT_SIGNED_IN' });
  assert.equal(gis.loads, 0, 'a sync before sign-in must not load Google');

  assert.equal(await tokens.signIn(), 'tok1');
  assert.equal(gis.loads, 1);
  assert.equal(gis.inits[0].client_id, 'web-client');
  assert.equal(gis.inits[0].scope, SCOPE);
  assert.equal(gis.requests[0].prompt, 'select_account');
  assert.equal(tokens.signedIn, true);
});
// An explicit sync (a click) may show a Google pop-up; a background one never does.
const CLICK = { allowPrompt: true };

test('a valid token is reused; near expiry an explicit sync renews it without a prompt', async () => {
  const { gis, tokens, clock } = await setup();
  await tokens.signIn();
  tokens.setHint('student@example.com');
  assert.equal(await tokens.getAccessToken(), 'tok1');
  clock.t += 3600_000 - 61_000; // more than a minute left
  assert.equal(await tokens.getAccessToken(), 'tok1');
  assert.equal(gis.requests.length, 1);

  clock.t += 2_000; // less than a minute left
  assert.equal(await tokens.getAccessToken(CLICK), 'tok2');
  assert.deepEqual(gis.requests[1], { prompt: '', login_hint: 'student@example.com' });
  assert.equal(gis.loads, 1, 'the script and token client are created once');
});

test('a background sync never opens Google, even right after a click', async () => {
  const { gis, tokens, clock } = await setup(); // canPrompt() is true here
  await tokens.signIn();
  clock.t += 3600_000;
  await assert.rejects(tokens.getAccessToken(), { code: 'NOT_SIGNED_IN', message: /click Sync now/ });
  await assert.rejects(tokens.getAccessToken({ force: true }), { code: 'NOT_SIGNED_IN' });
  assert.equal(gis.requests.length, 1);
});

test('force=true (after a 401) drops the cached token first; parallel callers share one request', async () => {
  const { gis, tokens } = await setup([undefined, undefined, { error: 'server_error' }]);
  await tokens.signIn();
  const [a, b] = await Promise.all([tokens.getAccessToken({ force: true, ...CLICK }), tokens.getAccessToken({ force: true, ...CLICK })]);
  assert.equal(a, 'tok2');
  assert.equal(b, 'tok2');
  assert.equal(gis.requests.length, 2);
  // the renewal after the next 401 fails: the rejected token must not come back
  await assert.rejects(tokens.getAccessToken({ force: true, ...CLICK }), { code: 'NOT_SIGNED_IN' });
  await assert.rejects(tokens.getAccessToken(), { code: 'NOT_SIGNED_IN' });
});

test('the user closing the pop-up or denying access is a cancelled sign-in', async () => {
  for (const reply of [{ popup: 'popup_closed' }, { error: 'access_denied' }]) {
    const { gis, tokens } = await setup([reply]);
    await assert.rejects(tokens.signIn(), { code: 'AUTH_CANCELLED' });
    assert.equal(tokens.signedIn, false);
    await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN' });
    assert.equal(gis.requests.length, 1, 'no silent retry after a cancelled sign-in');
    // a second attempt works
    assert.equal(await tokens.signIn(), 'tok2');
  }
});

test('blocked pop-up, missing Drive permission and other failures have their own codes', async () => {
  let { tokens, clock } = await setup([{ popup: 'popup_failed_to_open' }]);
  await assert.rejects(tokens.signIn(), { code: 'AUTH_POPUP_BLOCKED' });
  ({ tokens, clock } = await setup([undefined, { popup: 'popup_failed_to_open' }]));
  await tokens.signIn();
  clock.t += 3600_000;
  await assert.rejects(tokens.getAccessToken(CLICK), { code: 'AUTH_POPUP_BLOCKED' }, 'a blocked renewal is reported as blocked too');
  ({ tokens } = await setup([{ access_token: 'x', expires_in: 3600, scope: 'openid' }]));
  await assert.rejects(tokens.signIn(), { code: 'AUTH_SCOPE' });
  assert.equal(tokens.signedIn, false);
  ({ tokens } = await setup([{ popup: 'unknown' }]));
  await assert.rejects(tokens.signIn(), { code: 'AUTH_FAILED' });
  ({ tokens } = await setup([{ hang: true }], { timeoutMs: 20 }));
  await assert.rejects(tokens.signIn(), { code: 'AUTH_TIMEOUT' });
});

test('a failed silent renewal asks for a click; without user activation no pop-up is tried', async () => {
  let active = true;
  const { gis, tokens, clock } = await setup([undefined, { error: 'server_error' }], { canPrompt: () => active });
  await tokens.signIn();
  clock.t += 3600_000;
  await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN', message: /click Sync now/ });
  assert.equal(tokens.signedIn, true, 'the account stays; a click renews it');

  active = false;
  await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN' });
  assert.equal(gis.requests.length, 2, 'without user activation no pop-up is tried');

  active = true;
  assert.equal(await tokens.getAccessToken(CLICK), 'tok3');
  assert.equal(gis.requests[2].prompt, '');
});

test('when Google needs the user, renewal asks for a real sign-in and never picks an account itself', async () => {
  for (const error of ['consent_required', 'login_required', 'interaction_required', 'access_denied']) {
    const { gis, tokens, clock } = await setup([undefined, { error }]);
    await tokens.signIn();
    tokens.setHint('student@example.com');
    clock.t += 3600_000;
    await assert.rejects(tokens.getAccessToken(CLICK), { code: 'AUTH_SIGN_IN_REQUIRED' }, error);
    assert.equal(tokens.signedIn, false, error);
    await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN' }, error);
    assert.equal(gis.requests.length, 2, `${error}: no account chooser from a sync`);
    assert.ok(gis.requests.every((r) => r.prompt !== 'select_account' || r === gis.requests[0]), error);
  }
});

test('restore() after a reload renews silently for the remembered account; signOut forgets the token', async () => {
  const { gis, tokens } = await setup();
  tokens.restore({ email: 'student@example.com' });
  assert.equal(await tokens.getAccessToken(CLICK), 'tok1');
  assert.deepEqual(gis.requests[0], { prompt: '', login_hint: 'student@example.com' });
  tokens.signOut();
  assert.equal(tokens.signedIn, false);
  await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN' });
});

test('signOut rejects a Google request still waiting and ignores its late answer', async () => {
  const { tokens } = await setup([{ hang: true }]);
  const p = tokens.signIn();
  await new Promise((r) => setImmediate(r));
  tokens.signOut();
  await assert.rejects(p, { code: 'NOT_SIGNED_IN' });
  assert.equal(tokens.signedIn, false);
  await assert.rejects(tokens.getAccessToken(CLICK), { code: 'NOT_SIGNED_IN' });
});

test('loadGis adds the script once and fails cleanly when it cannot load', async () => {
  const { loadGis } = await load();
  const added = [];
  const doc = {
    head: { append: (el) => added.push(el) },
    createElement: () => ({ remove() {} }),
  };
  const p1 = loadGis({ doc });
  const p2 = loadGis({ doc });
  assert.equal(added.length, 1);
  assert.equal(added[0].src, 'https://accounts.google.com/gsi/client');
  assert.equal(added[0].async, true);
  added[0].onerror();
  await assert.rejects(p1, { code: 'AUTH_UNAVAILABLE' });
  await assert.rejects(p2, { code: 'AUTH_UNAVAILABLE' });

  // a later attempt may succeed
  const p3 = loadGis({ doc });
  assert.equal(added.length, 2);
  globalThis.google = { accounts: { oauth2: { initTokenClient() {} } } };
  try {
    added[1].onload();
    assert.equal(await p3, globalThis.google.accounts.oauth2);
  } finally {
    delete globalThis.google;
  }
});

test('signOut while the Google script is still loading cancels the sign-in before any pop-up', async () => {
  const { createGisTokenProvider } = await load();
  let finishLoad;
  const requests = [];
  const tokens = createGisTokenProvider({
    clientId: 'web-client',
    canPrompt: () => true,
    loadGis: () => new Promise((r) => { finishLoad = r; }),
  });
  const p = tokens.signIn();
  await new Promise((r) => setImmediate(r));
  tokens.signOut();
  finishLoad({ initTokenClient: (cfg) => ({ requestAccessToken: (o) => { requests.push(o); cfg.callback({ access_token: 'late', expires_in: 3600, scope: SCOPE }); } }) });
  await assert.rejects(p, { code: 'NOT_SIGNED_IN' });
  assert.deepEqual(requests, []);
  assert.equal(tokens.signedIn, false);
});
