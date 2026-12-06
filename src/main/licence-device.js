'use strict';
const { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('../platform/node');
const { hash, proofMessage } = require('./licence');

function storageError(message, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), { code: 'device_storage' });
}

function buildIdentity(privateKey) {
  const der = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const device = hash(der);
  return {
    device,
    request(route, fields) {
      const body = { ...fields, device, publicKey: der.toString('base64url'), timestamp: Date.now(),
        nonce: randomBytes(16).toString('hex') };
      return { ...body, signature: sign(null, proofMessage(route, body), privateKey).toString('base64url') };
    },
  };
}

async function loadDevice(settingsDir, safeStorage, { create = false } = {}) {
  const dir = path.join(settingsDir, 'device-identity');
  const file = path.join(dir, 'key.json');
  const encrypted = safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text');

  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw storageError('StudyNotes device key storage is temporarily unavailable', err);
    if (!create) return null;
    const privateKey = generateKeyPairSync('ed25519').privateKey;
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    let value;
    try { value = encrypted ? safeStorage.encryptString(pem).toString('base64') : pem; }
    catch (encErr) { throw storageError('StudyNotes device key storage is temporarily unavailable', encErr); }
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await atomicWrite(file, JSON.stringify({ encrypted, value }));
    if (!encrypted) console.warn('StudyNotes device key stored without OS encryption.');
    return buildIdentity(privateKey);
  }

  let saved;
  try { saved = JSON.parse(raw); }
  catch (err) { throw storageError('StudyNotes could not read its device key', err); }
  if (!saved || typeof saved.value !== 'string' || !saved.value) {
    throw storageError('StudyNotes could not read its device key');
  }
  if (saved.encrypted && !encrypted) {
    throw storageError('StudyNotes device key storage is temporarily unavailable');
  }

  let privateKey;
  try {
    const pem = saved.encrypted ? safeStorage.decryptString(Buffer.from(saved.value, 'base64')) : saved.value;
    const parsed = createPrivateKey(pem);
    if (parsed.asymmetricKeyType === 'ed25519') privateKey = parsed;
  } catch (err) {
    throw storageError('StudyNotes could not unlock its device key', err);
  }
  if (!privateKey) throw storageError('StudyNotes could not read its device key');

  if (create && encrypted && !saved.encrypted) {
    let value;
    try { value = safeStorage.encryptString(privateKey.export({ type: 'pkcs8', format: 'pem' })).toString('base64'); }
    catch (encErr) { throw storageError('StudyNotes device key storage is temporarily unavailable', encErr); }
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await atomicWrite(file, JSON.stringify({ encrypted: true, value }));
  }

  return buildIdentity(privateKey);
}

function createDeviceLoader(settingsDir, safeStorage) {
  let identity = null;
  let pending = null;
  return {
    get device() { return identity?.device; },
    load({ create = false } = {}) {
      if (identity) return Promise.resolve(identity);
      if (pending) {
        return pending.then((loaded) => (loaded || !create ? loaded : this.load({ create: true })));
      }
      const run = loadDevice(settingsDir, safeStorage, { create }).then(
        (loaded) => {
          if (loaded) identity = loaded;
          if (pending === run) pending = null;
          return loaded;
        },
        (err) => {
          if (pending === run) pending = null;
          throw err;
        },
      );
      pending = run;
      return run;
    },
  };
}

module.exports = { loadDevice, createDeviceLoader };
