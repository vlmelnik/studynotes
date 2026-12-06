import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createWorker } from './worker.mjs';
import issue from '../licence/make-key.js';
import licence from '../../src/main/licence.js';
import shared from '../../src/shared/licence.js';

const migrations = ['0001_daily_stats.sql', '0002_licence_activations.sql', '0003_licence_nonces.sql']
  .map(name => readFileSync(new URL('./migrations/' + name, import.meta.url), 'utf8'));
const issuer = generateKeyPairSync('ed25519');
const signer = generateKeyPairSync('ed25519');
const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = key => key.export({ type: key.type === 'public' ? 'spki' : 'pkcs8', format: 'pem' });
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const identities = new Map(Array.from({ length: 3 }, () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return [licence.hash(der), { publicKey: der.toString('base64url'), privateKey }];
}));
const [a, b, c] = identities.keys();
const day = 86_400_000;

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const sql of migrations) db.exec(sql);
  const env = {
    STATS_DB: { prepare: sql => ({
      bind: (...args) => ({
        // SQLite's Node adapter binds ?NNN through its named interface.
        first: async () => sql.includes('?1') ? db.prepare(sql).get(Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))) : db.prepare(sql).get(...args),
        run: async () => db.prepare(sql).run(...args),
      }),
      all: async () => ({ results: db.prepare(sql).all() }),
    }) },
    LICENCE_SIGNING_KEY: pem(signer.privateKey),
    LICENCE_ACCOUNT_SECRET: 'account-hmac-test-only',
    GOOGLE_CLIENT_ID: 'test-client',
    ADMIN_TOKEN: 'admin-test-only',
  };
  let time = Date.parse('2026-01-02T00:00:00Z');
  let kvWrites = 0;
  env.STATS_SALTS = {
    get: async () => null,
    put: async () => { kvWrites++; },
  };
  let googleCalls = 0;
  let jwksResponse = null;
  const cached = new Map();
  const worker = createWorker({
    now: () => time, issuingPublicKey: pem(issuer.publicKey),
    cache: {
      match: async req => cached.get(req.url)?.clone(),
      put: async (req, res) => { cached.set(req.url, res); },
    },
    fetch: async url => {
      assert.equal(url, 'https://www.googleapis.com/oauth2/v3/certs');
      googleCalls++;
      if (jwksResponse) return jwksResponse();
      return Response.json({ keys: [{ ...google.publicKey.export({ format: 'jwk' }), kid: 'test', alg: 'RS256' }] });
    },
  });
  const proof = (route, fields, timestamp = time) => {
    const { publicKey, privateKey } = identities.get(fields.device);
    const body = { ...fields, timestamp, publicKey, nonce: randomBytes(16).toString('hex') };
    return { ...body, signature: sign(null, licence.proofMessage(route, body), privateKey).toString('base64url') };
  };
  const call = async (route, body, method = body === undefined ? 'GET' : 'POST', admin = false) => {
    if (['activate', 'restore'].includes(route) && body && !Object.hasOwn(body, 'signature')) body = proof(route, body);
    const jobs = [];
    const response = await worker.fetch(new Request('https://worker.example.test/v1/licence/' + route, {
      method, ...(body !== undefined && { body: JSON.stringify(body) }),
      headers: admin ? { authorization: `Bearer ${env.ADMIN_TOKEN}` } : {},
    }), env, { waitUntil: job => jobs.push(job) });
    await Promise.all(jobs);
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const idToken = (sub = 'google-account', overrides = {}, kid = 'test') => {
    const msg = b64({ alg: 'RS256', kid }) + '.' + b64({
      sub, iss: 'https://accounts.google.com', aud: env.GOOGLE_CLIENT_ID, exp: time / 1000 + 300, ...overrides,
    });
    return msg + '.' + sign('RSA-SHA256', Buffer.from(msg), google.privateKey).toString('base64url');
  };
  const key = issue.makeKey(pem(issuer.privateKey), { name: 'Example licensee', id: 'key-001' });
  return { key, id: licence.keyId(key), idToken, call, proof, db, env, cached, now: () => time,
    kvWrites: () => kvWrites,
    schedule: () => worker.scheduled({}, env),
    setJwksResponse: fn => { jwksResponse = fn; },
    googleCalls: () => googleCalls, advance: ms => { time += ms; cached.clear(); } };
}

function checkToken(data, key, device, gen) {
  const token = licence.verifyActivation(data.token, pem(signer.publicKey));
  assert.ok(token);
  assert.equal(token.keyId, licence.keyId(key));
  assert.equal(token.device, device);
  assert.equal(token.gen, gen);
}

test('one device wins a concurrent claim and moves require an explicit request after 30 days', async t => {
  const { call, key, id, advance, db } = fixture(t);
  const [claimed, rejected] = await Promise.all([call('activate', { key, device: a }), call('activate', { key, device: b })]);
  assert.equal(claimed.status, 200);
  checkToken(claimed.data, key, a, 0);
  assert.equal(rejected.status, 409);
  assert.equal(rejected.data.code, 'in_use');
  assert.equal(rejected.data.canTransfer, false);
  advance(30 * day - 1);
  assert.equal((await call('activate', { key, device: b, transfer: true })).data.canTransfer, false);
  advance(1);
  assert.equal((await call('activate', { key, device: b })).data.canTransfer, true);
  checkToken((await call('activate', { key, device: b, transfer: true })).data, key, b, 1);
  checkToken((await call('activate', { key, device: b, transfer: true })).data, key, b, 1);
  assert.equal((await call('activate', { key, device: a, transfer: true })).data.canTransfer, false);
  assert.deepEqual((await call('revoked')).data, { version: 1, revoked: [], superseded: [{ keyId: id, gen: 1 }] });
  assert.equal((await call('status?ids=' + id)).status, 404);
  assert.equal(db.prepare('SELECT device FROM activations').get().device, b);
});

test('Google activation allows more devices and only the matching account can restore the signed key', async t => {
  const { call, key, id, idToken, db, env, googleCalls } = fixture(t);
  const token = idToken();
  const first = await call('activate', { key, device: a, idToken: token });
  assert.equal(first.status, 200);
  assert.equal(first.data.accountBound, true);
  checkToken((await call('activate', { key, device: b, idToken: token })).data, key, b, 0);
  assert.equal((await call('activate', { key, device: b, idToken: idToken('other'), transfer: true })).data.code, 'in_use');
  const restored = await call('restore', { device: c, idToken: token });
  checkToken(restored.data, key, c, 0);
  assert.equal(restored.data.key, key);
  assert.equal((await call('restore', { device: c, idToken: idToken('other') })).status, 404);
  assert.equal(googleCalls(), 1);
  const row = db.prepare('SELECT * FROM activations').get();
  assert.equal(row.key_id, id);
  assert.equal(row.device, null);
  assert.equal(row.account, createHmac('sha256', env.LICENCE_ACCOUNT_SECRET).update('google-account').digest('hex'));
  assert.equal(row.signed_key, key);
  assert.equal(row.key_hash, licence.hash(shared.readKey(key).data));
  assert.equal(JSON.stringify(row).includes('google-account'), false);
  assert.equal(Object.keys(row).some(column => /email|name/.test(column)), false);
});

test('device proofs bind the route, key, device, transfer and account, and the nonce cannot be reused', async t => {
  const { call, proof, key, idToken, now, db, kvWrites, schedule, advance } = fixture(t);
  const body = proof('activate', { key, device: a });
  const otherKey = issue.makeKey(pem(issuer.privateKey), { id: 'key-002' });
  const forgedKey = issue.makeKey(pem(generateKeyPairSync('ed25519').privateKey), { id: 'forged' });
  for (const [route, request] of [
    ['activate', { ...body, signature: undefined }],
    ['activate', { ...body, key: otherKey }],
    ['activate', { ...body, device: b }],
    ['activate', { ...body, idToken: idToken() }],
    ['activate', { ...body, transfer: true }],
    ['activate', proof('activate', { key, device: a }, now() - 600_001)],
    ['activate', proof('activate', { key, device: a }, now() + 600_001)],
    ['restore', body],
  ]) assert.equal((await call(route, request)).data.code, 'invalid_device');
  assert.equal((await call('activate', { key: forgedKey, device: a })).data.code, 'invalid_key');
  assert.equal((await call('activate', { key, device: a, idToken: 'bad.token.value' })).data.code, 'google_sign_in');
  assert.equal((await call('restore', { device: a, idToken: 'bad.token.value' })).data.code, 'google_sign_in');
  assert.equal(db.prepare('SELECT count(*) AS n FROM licence_nonces').get().n, 0);
  const replies = await Promise.all([call('activate', body), call('activate', body)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 409]);
  assert.equal((await call('activate', body)).data.code, 'replayed_request');
  assert.equal(kvWrites(), 0);
  const stored = db.prepare('SELECT * FROM licence_nonces WHERE device = ? AND nonce = ?').get(a, body.nonce);
  assert.equal(stored.expires_at, now() + 1_200_000);
  advance(600_000);
  await schedule();
  assert.equal(db.prepare('SELECT count(*) AS n FROM licence_nonces').get().n, 1);
  advance(600_000);
  await schedule();
  assert.equal(db.prepare('SELECT count(*) AS n FROM licence_nonces').get().n, 0);
});

test('a different device cannot attach a Google account without first being eligible to move', async t => {
  const { call, key, idToken, db } = fixture(t);
  await call('activate', { key, device: a });
  assert.equal(db.prepare('SELECT signed_key FROM activations').get().signed_key, null);
  assert.equal((await call('activate', { key, device: b, idToken: idToken() })).data.code, 'in_use');
  const attached = await call('activate', { key, device: a, idToken: idToken() });
  assert.equal(attached.data.accountBound, true);
  assert.equal(db.prepare('SELECT signed_key FROM activations').get().signed_key, key);
  checkToken((await call('restore', { device: b, idToken: idToken() })).data, key, b, 0);
});

test('admin reset starts a fresh 30-day transfer cooldown for the next device activation', async t => {
  const { call, key, id, advance } = fixture(t);
  const admin = (route, method) => call('admin' + route, undefined, method, true);
  assert.equal((await call('activate', { key, device: a })).status, 200);
  advance(35 * day);
  assert.equal((await admin('/' + id + '/reset', 'POST')).status, 200);
  checkToken((await call('activate', { key, device: b })).data, key, b, 1);
  const immediate = await call('activate', { key, device: c, transfer: true });
  assert.equal(immediate.status, 409);
  assert.equal(immediate.data.code, 'in_use');
  assert.equal(immediate.data.canTransfer, false);
  advance(30 * day);
  checkToken((await call('activate', { key, device: c, transfer: true })).data, key, c, 2);
});

test('malformed Google JWKS responses do not overwrite a valid cached key set', async t => {
  const { call, key, idToken, setJwksResponse, advance } = fixture(t);
  assert.equal((await call('activate', { key, device: a, idToken: idToken() })).status, 200);
  advance(61_000);
  setJwksResponse(() => Response.json({ keys: 'not-an-array' }));
  assert.equal((await call('restore', { device: b, idToken: idToken('google-account', {}, 'unknown-kid') })).status, 503);
  assert.equal((await call('restore', { device: b, idToken: idToken() })).status, 200);
});

test('invalid Google tokens do not claim a key on behalf of an account or fall back to a device', async t => {
  const { call, key, idToken, db } = fixture(t);
  const valid = idToken();
  const tampered = valid.slice(0, -10) + 'AAAAAAAAAA';
  for (const token of [null, tampered, idToken('sub', { aud: 'other' }), idToken('sub', { exp: 1 }),
    idToken('sub', { iss: 'https://example.test' }), idToken('sub', { azp: 'other' })]) {
    assert.equal((await call('activate', { key, device: a, idToken: token })).status, 401);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM activations').get().n, 0);
});

test('admin can revoke an unclaimed key, unrevoke and reset, and public revocation is cached under one path', async t => {
  const { call, key, id, idToken, cached, advance } = fixture(t);
  assert.equal((await call('admin')).status, 401);
  const admin = (route, method) => call('admin' + route, undefined, method, true);
  assert.equal((await admin('/' + id + '/revoke', 'POST')).status, 200);
  assert.equal((await admin('/' + id + '/revoke', 'POST')).status, 200);
  assert.equal((await call('activate', { key, device: a })).data.code, 'revoked');
  assert.deepEqual((await call('revoked?anything=ignored')).data, { version: 1, revoked: [id], superseded: [] });
  assert.equal((await admin('/' + id + '/unrevoke', 'POST')).status, 200);
  assert.equal((await admin('/' + id + '/unrevoke', 'POST')).status, 200);
  assert.deepEqual((await call('revoked')).data.revoked, [id]);
  assert.equal(cached.size, 1);
  advance(300_000);
  assert.deepEqual((await call('revoked')).data, { version: 2, revoked: [], superseded: [] });
  advance(300_000);
  await call('activate', { key, device: a, idToken: idToken() });
  await admin('/' + id + '/revoke', 'POST');
  assert.equal((await call('restore', { device: b, idToken: idToken() })).data.code, 'revoked');
  await admin('/' + id + '/unrevoke', 'POST');
  assert.equal((await admin('/' + id + '/reset', 'POST')).data.account, null);
  assert.equal((await call('restore', { device: b, idToken: idToken() })).status, 404);
  checkToken((await call('activate', { key, device: b })).data, key, b, 1);
  assert.equal((await admin('')).data[0].key_id, id);
  const show = await admin('/' + id);
  assert.equal(show.data.device, b);
  assert.equal(show.data.signed_key, undefined);
  assert.deepEqual((await call('revoked')).data, { version: 5, revoked: [], superseded: [{ keyId: id, gen: 1 }] });
});
