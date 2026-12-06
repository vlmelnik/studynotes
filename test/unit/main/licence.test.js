'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { makeKey } = require('../../../tools/licence/make-key');
const { verify, state, keyId, acceptsRevocations, proofMessage } = require('../../../src/main/licence');
const { loadDevice } = require('../../../src/main/licence-device');
const { checkKey, beforePack } = require('../../../scripts/check-activation-key');
const { readKey, isTestBuild, licenceState } = require('../../../src/shared/licence');

const pair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { pub: publicKey.export({ type: 'spki', format: 'pem' }), priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
};

test('revocation snapshots cannot roll back a newer revoke or unrevoke', () => {
  const snapshot = { version: 3, revoked: ['a'.repeat(64)], superseded: [] };
  assert.equal(acceptsRevocations(snapshot, { version: 4, revoked: [] }), false);
  assert.equal(acceptsRevocations({ ...snapshot, version: 5, revoked: [] }, snapshot), true);
  assert.equal(acceptsRevocations({ revoked: [], superseded: [] }, snapshot), false);
});

test('stable packaging requires an Ed25519 public key and prerelease packaging stays open', () => {
  const config = require('../../../package.json');
  assert.equal(config.build.beforePack, './scripts/check-activation-key.js');
  assert.doesNotThrow(() => beforePack({ packager: { appInfo: { version: '1.9.0-beta.1' } } }));
  for (const invalid of ['REPLACE_WITH_ACTIVATION_PUBLIC_KEY', '-----BEGIN PUBLIC KEY-----\ninvalid']) {
    assert.throws(() => checkKey('1.9.0', invalid), /Stable packaging requires a valid Ed25519 ACTIVATION_PUBLIC_KEY/);
  }
  assert.doesNotThrow(() => checkKey('1.9.0', pair().pub));
});

test('an encrypted device identity survives restarts, while a copy without its OS key cannot reuse it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-device-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const mockStorage = label => ({
    isEncryptionAvailable: () => true,
    encryptString: pem => Buffer.from(label + pem),
    decryptString: bytes => {
      const content = bytes.toString();
      if (!content.startsWith(label)) throw new Error('Different OS key');
      return content.slice(label.length);
    },
  });
  const storage = mockStorage('original:');
  const profile = path.join(dir, 'original');
  const first = await loadDevice(profile, storage);
  const file = path.join('device-identity', 'key.json');
  assert.equal(JSON.parse(await fs.readFile(path.join(profile, file), 'utf8')).encrypted, true);
  await assert.rejects(loadDevice(profile, { isEncryptionAvailable: () => false }), /temporarily unavailable/);
  const restart = await loadDevice(profile, storage);
  assert.equal(restart.device, first.device);
  const request = restart.request('restore', { idToken: 'test-token' });
  const pub = crypto.createPublicKey({ key: Buffer.from(request.publicKey, 'base64url'), type: 'spki', format: 'der' });
  assert.ok(crypto.verify(null, proofMessage('restore', request), pub, Buffer.from(request.signature, 'base64url')));
  const copy = path.join(dir, 'copy');
  await fs.cp(profile, copy, { recursive: true });
  assert.notEqual((await loadDevice(copy, mockStorage('different:'))).device, first.device);
  assert.equal((await loadDevice(profile, storage)).device, first.device);
});

test('the plain fallback logs once and can be encrypted later without changing device identity', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-device-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const warn = t.mock.method(console, 'warn', () => {});
  const unavailable = { isEncryptionAvailable: () => false };
  const first = await loadDevice(dir, unavailable);
  assert.equal((await loadDevice(dir, unavailable)).device, first.device);
  assert.equal(warn.mock.callCount(), 1);
  const upgraded = await loadDevice(dir, { isEncryptionAvailable: () => true, encryptString: pem => Buffer.from(pem) });
  assert.equal(upgraded.device, first.device);
});

test('Pro keys: made with the private key, checked offline with the public one', () => {
  const k = pair();
  const key = makeKey(k.priv, { name: 'Anna Beta', id: 'beta-01', issued: '2026-12-05' });
  assert.match(key, /^SNPRO-[\w-]+\.[\w-]+$/);
  assert.deepStrictEqual(readKey(key).payload, { v: 1, id: 'beta-01', name: 'Anna Beta', features: ['pro'], issued: '2026-12-05' });
  assert.strictEqual(verify(key, k.pub), true);
  assert.strictEqual(verify(` ${key.slice(0, 20)}\n${key.slice(20)} `, k.pub), true, 'spaces / line breaks from copying are fine');
  assert.strictEqual(verify(key, pair().pub), false, 'another key pair: not valid');
  const forged = key.replace(/^SNPRO-[\w-]+/, 'SNPRO-' + Buffer.from(JSON.stringify({ v: 1, id: 'x', name: 'Me', features: ['pro'] })).toString('base64url'));
  assert.strictEqual(verify(forged, k.pub), false, 'a changed payload: not valid');
  assert.strictEqual(state({ version: '1.9.0', key, issuingKey: k.pub }).pro, false, 'a key alone does not unlock Pro');
});

test('stable Pro checks the activation signature, key, device and last known revocations', () => {
  const issuer = pair();
  const server = pair();
  const key = makeKey(issuer.priv);
  const device = 'a'.repeat(64);
  const payload = { v: 1, keyId: keyId(key), device, issued: 1, gen: 0 };
  const sign = (p, privateKey = server.priv) => {
    const data = Buffer.from(JSON.stringify(p)).toString('base64url');
    return data + '.' + crypto.sign(null, Buffer.from(data), privateKey).toString('base64url');
  };
  const token = sign(payload);
  const options = { version: '1.9.0', key, issuingKey: issuer.pub, activationKey: server.pub, device, token };
  assert.strictEqual(state(options).pro, true);
  for (const change of [
    { token: sign(payload, issuer.priv) },
    { token: sign({ ...payload, v: 2 }) },
    { token: sign({ ...payload, gen: -1 }) },
    { device: 'b'.repeat(64) },
    { key: makeKey(issuer.priv) },
    { revocations: { revoked: [payload.keyId], superseded: [] } },
    { revocations: { revoked: [], superseded: [{ keyId: payload.keyId, gen: 1 }] } },
  ]) assert.strictEqual(state({ ...options, ...change }).pro, false);
  assert.strictEqual(state({ ...options, token: sign({ ...payload, gen: 1 }),
    revocations: { revoked: [], superseded: [{ keyId: payload.keyId, gen: 1 }] } }).pro, true);
});

test('Pro state: test builds open everything; stable needs a valid, unexpired key with pro', () => {
  assert.strictEqual(isTestBuild('1.9.0-beta.6'), true);
  assert.strictEqual(isTestBuild('1.9.0'), false);
  assert.deepStrictEqual(licenceState({ version: '1.9.0-beta.6', key: '' }), { pro: true, reason: 'test build' });
  assert.strictEqual(licenceState({ version: '1.9.0', key: '' }).pro, false);
  assert.strictEqual(licenceState({ version: '1.9.0', key: 'hello' }).reason, 'not a StudyNotes Pro key');
  const k = pair();
  const old = makeKey(k.priv, { name: 'A', expires: '2026-01-31' });
  assert.match(licenceState({ version: '1.9.0', key: old, verified: true, today: '2026-12-05' }).reason, /expired on 2026-01-31/);
  const noPro = makeKey(k.priv, { name: 'A', features: ['other'] });
  assert.strictEqual(licenceState({ version: '1.9.0', key: noPro, verified: true }).pro, false);
  assert.strictEqual(licenceState({ version: '1.9.0', key: makeKey(k.priv, {}), verified: false }).pro, false, 'unsigned: never');
});
