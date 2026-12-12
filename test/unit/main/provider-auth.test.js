'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { ProviderAuth, signInUrl } = require('../../../src/main/provider-auth');
const { parseStatus } = require('../../../src/main/provider-status');

test('only public account fields, explicit sign-in states and known providers', () => {
  const account = { email: 'demo@example.invalid', subscriptionType: 'pro', extra: 'private' };
  const expected = { state: 'ready', account: account.email, plan: 'pro' };
  assert.deepEqual(parseStatus('claude', JSON.stringify({ ...account, loggedIn: true }), 0), expected);
  assert.deepEqual(parseStatus('codex', { account: { ...account, planType: 'pro' } }), expected);
  assert.equal(parseStatus('agy', 'Signed in as demo@example.invalid (Google OAuth).', 0).account, account.email);
  assert.equal(parseStatus('claude', '{"loggedIn":false}', 1).state, 'signedOut');
  assert.equal(parseStatus('codex', { account: null }).state, 'signedOut');
  assert.equal(parseStatus('agy', 'Not signed in.', 1).state, 'signedOut');
  assert.equal(parseStatus('agy', 'unknown flag', 2).state, 'error');
  assert.equal(parseStatus('claude', 'crash', 1).state, 'error');
  assert.equal(parseStatus('codex', {}).state, 'error');
});

function fixture(timeout = 5000) {
  const calls = [], opened = [];
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const auth = new ProviderAuth({
    spawn: (...args) => { calls.push(args); return child; },
    kill: (p, opts) => { p.killed = opts || true; },
    openExternal: (url) => opened.push(url), timeout, drain: 5,
  });
  return { auth, child, calls, opened };
}

test('device flow: fixed arguments, partial ANSI output, only link and code, success clears both', async () => {
  const { auth, child, calls, opened } = fixture();
  auth.start('codex', 'login', 'test');
  assert.deepEqual(calls[0].slice(0, 2), ['test', ['login', '--device-auth']]);
  assert.throws(() => auth.start('codex', 'logout', 'test'));
  child.stderr.write('unrelated secret\nhttps://auth.openai.');
  child.stderr.write('com/codex/device\n\x1b[32mABCD-12345\x1b[0m\n');
  assert.deepEqual(auth.read('codex'), { state: 'running', host: 'auth.openai.com', code: 'ABCD-12345' });
  await auth.open('codex');
  assert.deepEqual(opened, ['https://auth.openai.com/codex/device']);
  child.emit('close', 0);
  assert.deepEqual(auth.read('codex'), { state: 'done' });
  assert.equal(await auth.open('codex'), false);
});

test('reject other hosts, provider mixups, userinfo, tokens and unsafe schemes', () => {
  for (const url of ['http://claude.ai/oauth/authorize', 'file:///tmp/a', 'https://x@claude.ai/oauth/authorize',
    'https://claude.ai.example.org/oauth/authorize', 'https://notclaude.com/cai/oauth/authorize', 'https://claude.com/oauth/authorize',
    'https://claude.com/cai/oauth/authorize/../../x', 'https://auth.openai.com/codex/device', 'https://claude.ai:3000/oauth/authorize',
    'https://claude.ai/oauth/authorize?access_token=x', 'https://claude.ai/oauth/authorize#token=x']) {
    assert.equal(signInUrl('claude', url), null);
  }
  assert.ok(signInUrl('claude', 'https://claude.ai/oauth/authorize?code=true&state=a'));
  assert.ok(signInUrl('claude', 'https://claude.com/cai/oauth/authorize?code=true&client_id=a&state=b'));
  assert.equal(signInUrl('claude', 'https://claude.ai/oauth/authorize?code=private'), null);
  assert.ok(signInUrl('agy', 'https://accounts.google.com/o/oauth2/v2/auth?state=a'));
  const { auth } = fixture();
  assert.throws(() => auth.start('__proto__', 'login', 'test'));
  assert.throws(() => auth.start('claude', 'exec', 'test'));
});

test('cancel kills only the pending CLI and ignores late output and exit', () => {
  const { auth, child, calls } = fixture();
  auth.start('agy', 'login', 'test');
  assert.deepEqual(calls[0][1], ['login']);
  auth.cancel('agy');
  child.stdout.write('https://accounts.google.com/o/oauth2/v2/auth\n');
  child.emit('close', 0);
  assert.ok(child.killed);
  assert.deepEqual(auth.read('agy'), { state: 'cancelled' });
});

test('timeout stops the process', async () => {
  const { auth, child } = fixture(5);
  auth.start('claude', 'login', 'test');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(child.killed);
  assert.equal(auth.read('claude').state, 'timeout');
});

test('missing CLI, spawn error, failed logout and death by signal never report success', () => {
  const { auth, child, calls } = fixture();
  auth.start('claude', 'login', null);
  assert.equal(auth.read('claude').state, 'missing');
  auth.start('claude', 'login', 'test');
  child.emit('error', { code: 'ENOENT' });
  assert.equal(auth.read('claude').state, 'missing');
  auth.start('claude', 'logout', 'test');
  assert.deepEqual(calls.at(-1)[1], ['auth', 'logout']);
  child.emit('close', 1);
  assert.equal(auth.read('claude').state, 'error');
  auth.start('codex', 'login', 'test');
  child.emit('close', null, 'SIGKILL');
  assert.equal(auth.read('codex').state, 'error');
});

test('quitting ends the pending CLI before the app is gone', () => {
  const { auth, child } = fixture();
  auth.start('codex', 'login', 'test');
  auth.close();
  assert.deepEqual(child.killed, { sync: true });
});

test('a CLI that exited is finished although a helper keeps its output open', async () => {
  const { auth, child } = fixture();
  auth.start('claude', 'login', 'test');
  child.emit('exit', 0);
  assert.equal(auth.read('claude').state, 'running');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(auth.read('claude').state, 'done');
});
