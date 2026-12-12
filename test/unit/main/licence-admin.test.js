'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { main } = require('../../../tools/licence/admin');
const { verify, keyId, hash } = require('../../../src/main/licence');
const { makeKey } = require('../../../tools/licence/issue');

function fixture(t, { shop } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pro-admin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pem = path.join(dir, 'issuer.pem');
  fs.writeFileSync(pem, priv);
  const calls = [];
  const fingerprint = hash(publicKey.export({ type: 'spki', format: 'der' }));
  const response = { migration: 4, secrets: { ADMIN_TOKEN: true }, issuer: fingerprint,
    activation: fingerprint, shop: null, google: true, rateLimit: true, shopEnabled: false };
  const run = (...args) => main(args, {
    env: { ADMIN_TOKEN: 'test-only', STUDYNOTES_LICENCE_ADMIN_URL: 'https://worker.example.test' },
    issuer: pub, activation: pub, shop: shop ? pub : '',
    fetch: async (url, opts) => {
      calls.push({ url: url.href, ...opts });
      return Response.json(url.pathname.endsWith('/check') ? response : [{ created: 0, last_transfer: null }]);
    },
  });
  return { dir, pem, pub, priv, run, calls, response };
}

test('bulk issuance signs independent keys, quotes CSV, refuses overwrites and works offline', async t => {
  const { dir, pem, pub, run, calls } = fixture(t);
  const csv = path.join(dir, 'keys.csv');
  await run('make', pem, csv, '--count', '3');
  const keys = fs.readFileSync(csv, 'utf8').match(/SNPRO-[\w-]+\.[\w-]+/g);
  assert.equal(new Set(keys).size, 3);
  assert.ok(keys.every(k => verify(k, pub)));
  await assert.rejects(run('make', pem, csv, '--count', '1'), { code: 'EEXIST' });
  await assert.rejects(run('make', pem, csv, '--count', '-2'));
  const names = path.join(dir, 'names.txt');
  fs.writeFileSync(names, 'Test, "sample"\n=1+1\n');
  await run('make', pem, csv + '2', '--names', names, '--expires', '2099-12-31');
  const text = fs.readFileSync(csv + '2', 'utf8');
  assert.match(text, /"Test, ""sample"""/);
  assert.match(text, /'=1\+1/);
  assert.equal(calls.length, 0);
});

test('admin hashes verified pasted keys locally and formats dates', async t => {
  const { priv, run, calls } = fixture(t);
  const key = makeKey(priv);
  for (const cmd of ['show', 'reset', 'revoke', 'unrevoke']) {
    await run(cmd, key);
    const call = calls.at(-1);
    assert.ok(call.url.endsWith('/' + keyId(key) + (cmd === 'show' ? '' : '/' + cmd)));
    assert.equal(call.method, cmd === 'show' ? 'GET' : 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(JSON.stringify(call).includes(key), false);
  }
  await assert.rejects(run('reset', key + 'bad'));
  assert.equal(calls.length, 4);
  for (const cmd of ['list', 'orders', 'totals']) assert.match(JSON.stringify(await run(cmd)), /1970-01-01/);
});

test('check compares public fingerprints, detects drift and exposes no secret', async t => {
  const { run, response, pem } = fixture(t);
  const info = await run('check', '--issuer', pem);
  assert.equal(info.keys.issuer, true);
  assert.equal(info.keys.activation, true);
  assert.equal(info.keys.shop, null);
  assert.equal(info.keys.localIssuer, true);
  assert.doesNotMatch(JSON.stringify(info), /test-only|PRIVATE KEY|PUBLIC KEY/);
  response.activation = 'wrong';
  assert.equal((await run('check')).keys.activation, false);
});

test('check: a shop key known to the app but not on the Worker yet is fine; a wrong one is not', async t => {
  const { run, response } = fixture(t, { shop: true });
  Object.assign(response.secrets, { LICENCE_SIGNING_KEY: true, LICENCE_ACCOUNT_SECRET: true });
  const closed = await run('check');
  assert.equal(closed.keys.shop, null);
  assert.equal(closed.ok, true);
  response.secrets.LICENCE_SHOP_SIGNING_KEY = true;
  Object.assign(response, { shop: 'other', shopEnabled: true });
  assert.equal((await run('check')).ok, false);
  response.shop = response.issuer;
  assert.equal((await run('check')).ok, true);
});
