import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createWorker } from './worker.mjs';
import issue from '../licence/make-key.js';
import licence from '../../src/main/licence.js';
import shared from '../../src/shared/licence.js';

const migrations = ['0001_daily_stats.sql', '0002_licence_activations.sql', '0003_licence_nonces.sql', '0004_licence_orders.sql']
  .map(name => readFileSync(new URL('./migrations/' + name, import.meta.url), 'utf8'));
const issuer = generateKeyPairSync('ed25519');
const signer = generateKeyPairSync('ed25519');
const shop = generateKeyPairSync('ed25519');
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

function fixture(t, beforeUpgrade = () => {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const sql of migrations.slice(0, 3)) db.exec(sql);
  beforeUpgrade(db);
  db.exec(migrations[3]);
  const env = {
    STATS_DB: {
      batch: async statements => {
        db.exec('BEGIN');
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.all());
          db.exec('COMMIT');
          return results;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      prepare: sql => ({
      bind: (...args) => ({
        // SQLite's Node adapter binds ?NNN through its named interface.
        first: async () => sql.includes('?1') ? db.prepare(sql).get(Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))) : db.prepare(sql).get(...args),
        run: async () => db.prepare(sql).run(...args),
        all: async () => ({ results: db.prepare(sql).all(...args) }),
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
    now: () => time, issuingPublicKey: pem(issuer.publicKey), shopPublicKey: pem(shop.publicKey),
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
    if (['activate', 'restore', 'claim', 'release'].includes(route) && body && !Object.hasOwn(body, 'signature')) body = proof(route, body);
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
  return { key, id: licence.keyId(key), idToken, call, proof, db, env, worker, cached, now: () => time,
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

test('release needs this device, supersedes its token and permits only one early move a week', async t => {
  const { call, proof, key, id, advance, idToken } = fixture(t);
  await call('activate', { key, device: a });
  assert.equal((await call('release', { key, device: b })).status, 409);
  const request = proof('release', { key, device: a });
  assert.equal((await call('release', { ...request, device: b })).status, 400);
  assert.equal((await call('release', request)).data.released, true);
  assert.equal((await call('release', request)).data.code, 'replayed_request');
  assert.deepEqual((await call('revoked')).data.superseded, [{ keyId: id, gen: 1 }]);
  checkToken((await call('activate', { key, device: b })).data, key, b, 1);
  assert.equal((await call('release', { key, device: b })).data.code, 'release_limit');
  advance(7 * day);
  assert.equal((await call('release', { key, device: b })).status, 200);
  await call('activate', { key, device: b, idToken: idToken() });
  assert.equal((await call('release', { key, device: b })).status, 409);
});

function store(f) {
  const reference = randomBytes(32).toString('hex');
  const purchase = licence.purchaseId(reference, a);
  const secret = randomBytes(32).toString('hex');
  Object.assign(f.env, {
    LICENCE_SHOP_SIGNING_KEY: pem(shop.privateKey), LICENCE_WEBHOOK_SECRET: secret,
    SHOP_PROVIDER: 'paddle', SHOP_PRODUCT: 'pri_test',
    SHOP_PRICE: '12.34', SHOP_CURRENCY: 'EUR',
    PADDLE_CLIENT_TOKEN: 'live_test',
  });
  const hook = async (event, { stale = false, tamper = false, invalid = false } = {}) => {
    const raw = JSON.stringify(event, null, 2);
    const ts = f.now() / 1000 - (stale ? 10 : 0);
    const mac = createHmac('sha256', secret).update(ts + ':' + raw).digest('hex');
    const sig = invalid ? 'bad' : mac;
    const headers = { 'Paddle-Signature': 'ts=' + ts + ';h1=' + sig };
    const response = await f.worker.fetch(new Request('https://worker.example.test/v1/licence/webhook/paddle',
      { body: raw + (tamper ? ' ' : ''), method: 'POST', headers }), f.env, {});
    return response.status;
  };
  return { hook, reference, purchase };
}

test('disabled or mismatched shop never offers checkout or accepts orders', async t => {
  const f = fixture(t);
  assert.deepEqual((await f.call('offer')).data, { available: false });
  assert.equal((await f.call('claim', { device: a })).data.code, 'not_available');
  assert.equal((await f.call('webhook/paddle', {})).data.code, 'not_available');
  store(f);
  for (const key of [issuer.privateKey, signer.privateKey]) {
    f.env.LICENCE_SHOP_SIGNING_KEY = pem(key);
    assert.equal((await f.call('offer')).data.available, false);
  }
});

const paidOrder = (id, purchase) => ({ event_type: 'transaction.completed', data: { id, status: 'completed',
  custom_data: { purchase }, items: [{ price: { id: 'pri_test' } }] } });
const adjustment = (id, action, more) => ({ event_type: 'adjustment.updated',
  data: { action, status: 'approved', transaction_id: id, type: 'full', ...more } });

test('signed orders only: raw signature, product, device-bound retries, concurrent claims, replay and refund', async t => {
  const f = fixture(t);
  const { hook, reference, purchase } = store(f);
  const claim = { reference, device: a };
  const event = paidOrder('txn_42', purchase);
  assert.equal((await f.call('offer')).data.available, true);
  for (const opts of [{ tamper: true }, { invalid: true }, { stale: true }]) assert.equal(await hook(event, opts), 401);
  event.data.items[0].price.id = 'pri_other';
  await hook(event);
  event.data.items[0].price.id = 'pri_test';
  event.data.status = 'billed';
  await hook(event);
  event.data.status = 'completed';
  assert.equal((await f.call('claim', claim)).data.code, 'pending');
  assert.equal((await f.call('admin/orders', undefined, 'GET', true)).data.length, 0);
  assert.deepEqual(await Promise.all([hook(event), hook(event)]), [200, 200]);
  const proof = f.proof('claim', claim);
  assert.equal((await f.call('claim', { ...proof, reference: purchase })).status, 400);
  const [paid, other] = await Promise.all([f.call('claim', proof), f.call('claim', { reference, device: b })]);
  assert.equal(other.data.code, 'pending');
  assert.equal((await f.call('claim', proof)).data.code, 'replayed_request');
  assert.equal(licence.verify(paid.data.key, pem(shop.publicKey)), true);
  checkToken(paid.data, paid.data.key, a, 0);
  assert.equal((await f.call('claim', claim)).data.key, paid.data.key);
  assert.equal((await f.call('activate', { key: paid.data.key, device: a })).status, 200);
  assert.equal((await f.call('activate', { key: issue.makeKey(pem(shop.privateKey)), device: b })).status, 400);
  const orders = (await f.call('admin/orders', undefined, 'GET', true)).data;
  assert.equal(orders.length, 1);
  assert.equal(JSON.stringify(orders).includes(purchase), false);
  await hook(adjustment('txn_42', 'refund'));
  await hook(event);
  assert.equal((await f.call('claim', claim)).data.code, 'revoked');
  assert.equal((await f.call('activate', { key: paid.data.key, device: a })).data.code, 'revoked');
  assert.deepEqual((await f.call('revoked')).data.revoked, [licence.keyId(paid.data.key)]);
});

test('a refund that arrives before the payment blocks the order; a pending one does nothing', async t => {
  const f = fixture(t);
  const { hook, reference, purchase } = store(f);
  assert.equal(await hook(adjustment('txn_test', 'refund', { status: 'pending_approval' })), 200);
  assert.equal(f.db.prepare('SELECT count(*) n FROM orders').get().n, 0);
  await hook(adjustment('txn_test', 'refund'));
  await hook(paidOrder('txn_test', purchase));
  assert.equal((await f.call('claim', { reference, device: a })).data.key, undefined);
  await hook(paidOrder('txn_next', purchase));
  const result = await f.call('claim', { reference, device: a });
  checkToken(result.data, result.data.key, a, 0);
});

test('only money that really went back takes Pro away; a won dispute gives it back', async t => {
  const f = fixture(t);
  const { hook, reference, purchase } = store(f);
  await hook(paidOrder('txn_1', purchase));
  const { key } = (await f.call('claim', { reference, device: a })).data;
  const id = licence.keyId(key);
  const revoked = () => f.db.prepare('SELECT revoked FROM activations WHERE key_id = ?').get(id).revoked;
  const unrevoke = () => f.call('admin/' + id + '/unrevoke', undefined, 'POST', true);
  for (const kept of [adjustment('txn_1', 'refund', { type: 'partial' }), adjustment('txn_1', 'credit'),
    adjustment('txn_1', 'refund', { type: null, items: [{ type: 'full' }, { type: 'tax' }] }),
    adjustment('txn_1', 'refund', { type: null }), adjustment('txn_1', 'chargeback_reverse')]) {
    assert.equal(await hook(kept), 200);
    assert.equal(revoked(), 0, JSON.stringify(kept.data));
  }
  for (const back of [adjustment('txn_1', 'refund'), adjustment('txn_1', 'refund', { type: null, items: [{ type: 'full' }] }),
    adjustment('txn_1', 'chargeback', { type: 'partial' }), adjustment('txn_1', 'chargeback_warning')]) {
    await hook(back);
    assert.equal(revoked(), 1, JSON.stringify(back.data));
    assert.equal((await unrevoke()).status, 200);
    assert.equal(revoked(), 0);
    assert.equal((await f.call('claim', { reference, device: a })).data.key, key);
  }
  assert.equal((await f.call('admin/totals', undefined, 'GET', true)).data.refunded, 0);
});

test('a second payment from one checkout link and an order without a reference stay visible without a key', async t => {
  const f = fixture(t);
  const { hook, reference, purchase } = store(f);
  await hook(paidOrder('txn_1', purchase));
  const { key } = (await f.call('claim', { reference, device: a })).data;
  await hook(paidOrder('txn_2', purchase));
  await hook(paidOrder('txn_3'));
  await hook(paidOrder('txn_3', 'nonsense'));
  const orders = (await f.call('admin/orders', undefined, 'GET', true)).data;
  assert.deepEqual(orders.map(o => [o.order_id, o.key_id, o.state]).sort(),
    [['txn_1', licence.keyId(key), 'paid'], ['txn_2', null, 'paid'], ['txn_3', null, 'paid']]);
  await hook(adjustment('txn_2', 'refund'));
  assert.equal((await f.call('claim', { reference, device: a })).data.key, key);
});

test('rate limit before parsing and writing, no IP in the binding key', async t => {
  const f = fixture(t);
  store(f);
  const keys = [];
  f.env.LICENCE_LIMIT = { limit: async ({ key }) => { keys.push(key); return { success: false }; } };
  for (const route of ['claim', 'activate', 'restore', 'webhook/paddle', 'release']) {
    const res = await f.worker.fetch(new Request('https://worker.example.test/v1/licence/' + route,
      { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1' } }), f.env, {});
    assert.equal(res.status, 429);
  }
  assert.equal(new Set(keys).size, 5);
  assert.ok(keys.every(k => !k.includes('192.0.2.1')));
});

test('old activations migrate intact, admin mutations audited, diagnostics omit secrets', async t => {
  const old = issue.makeKey(pem(issuer.privateKey), { name: 'Example licensee', id: 'key-001' });
  const f = fixture(t, db => {
    db.prepare('INSERT INTO activations (key_id,key_hash,device,created,gen) VALUES (?,?,?,?,4)')
      .run(licence.keyId(old), licence.hash(shared.readKey(old).data), a, Date.now());
  });
  checkToken((await f.call('activate', { key: old, device: a })).data, old, a, 4);
  const admin = path => f.call('admin/' + path, undefined, 'GET', true);
  assert.equal((await f.call('admin/check')).status, 401);
  const info = (await admin('check')).data;
  assert.equal(info.migration, 4);
  assert.equal(info.secrets.LICENCE_SHOP_SIGNING_KEY, false);
  assert.equal(JSON.stringify(info).includes('PRIVATE KEY'), false);
  for (const cmd of ['revoke', 'unrevoke', 'reset']) await f.call('admin/' + f.id + '/' + cmd, undefined, 'POST', true);
  assert.deepEqual(f.db.prepare('SELECT action FROM licence_audit WHERE key_id=?').all(f.id).map(r => r.action),
    ['revoke', 'unrevoke', 'reset']);
  assert.equal((await admin('totals')).data.activations, 1);
});

test('a refund between reading the paid order and claiming blocks activation', async t => {
  const f = fixture(t);
  const { hook, reference, purchase } = store(f);
  await hook({ event_type: 'transaction.completed', data: { id: 'txn_race', status: 'completed',
    custom_data: { purchase }, items: [{ price: { id: 'pri_test' } }] } });
  const { prepare } = f.env.STATS_DB;
  f.env.STATS_DB.prepare = sql => {
    if (!sql.includes('SELECT * FROM orders')) return prepare(sql);
    return { bind: (...args) => ({ first: async () => {
      const row = await prepare(sql).bind(...args).first();
      await hook({ event_type: 'adjustment.updated', data: { action: 'refund', type: 'full', status: 'approved', transaction_id: 'txn_race' } });
      return row;
    } }) };
  };
  const result = await f.call('claim', { reference, device: a });
  assert.equal(result.data.code, 'revoked');
  assert.equal(result.data.key, undefined);
  assert.equal(f.db.prepare('SELECT device FROM activations').get().device, null);
});

test('Paddle checkout only interpolates a digest and public settings, and missing config fails closed', async t => {
  const f = fixture(t);
  const { purchase } = store(f);
  const checkout = value => f.worker.fetch(new Request('https://worker.example.test/v1/licence/checkout?purchase=' +
    encodeURIComponent(value)), f.env, {});
  assert.equal((await checkout('<script>')).status, 400);
  const response = await checkout(purchase);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const page = await response.text();
  assert.ok(page.includes(purchase) && page.includes('customData') && page.includes(f.env.SHOP_PRODUCT));
  assert.ok(!page.includes(f.env.LICENCE_WEBHOOK_SECRET) && !page.includes('PRIVATE KEY'));
  for (const field of ['SHOP_CURRENCY', 'SHOP_PRICE', 'SHOP_PRODUCT', 'PADDLE_CLIENT_TOKEN', 'LICENCE_WEBHOOK_SECRET',
    'LICENCE_SHOP_SIGNING_KEY', 'LICENCE_SIGNING_KEY']) {
    const saved = f.env[field];
    delete f.env[field];
    assert.equal((await f.call('offer')).data.available, false, field);
    assert.equal((await checkout(purchase)).status, 404);
    f.env[field] = saved;
  }
});

test('failed audit write rolls back the administrative mutation', async t => {
  const f = fixture(t);
  await f.call('activate', { key: f.key, device: a });
  f.db.exec("CREATE TRIGGER reject_audit BEFORE INSERT ON licence_audit BEGIN SELECT RAISE(ABORT, 'failed'); END;");
  assert.equal((await f.call('admin/' + f.id + '/revoke', undefined, 'POST', true)).status, 503);
  assert.equal(f.db.prepare('SELECT revoked FROM activations').get().revoked, 0);
  assert.equal((await f.call('revoked')).data.version, 0);
});
