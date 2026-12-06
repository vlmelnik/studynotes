'use strict';
const { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { atomicWrite } = require('../platform/node');
const { hash, proofMessage } = require('./licence');

async function loadDevice(settingsDir, safeStorage) {
  const dir = path.join(settingsDir, 'device-identity');
  const file = path.join(dir, 'key.json');
  const encrypted = safeStorage.isEncryptionAvailable() &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text');
  let saved;
  try { saved = JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (err) { if (err.code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err; }
  if (saved?.encrypted && !encrypted) throw new Error('StudyNotes device key storage is temporarily unavailable');

  let privateKey;
  try {
    if (saved?.value) {
      const pem = saved.encrypted ? safeStorage.decryptString(Buffer.from(saved.value, 'base64')) : saved.value;
      const parsed = createPrivateKey(pem);
      if (parsed.asymmetricKeyType === 'ed25519') privateKey = parsed;
    }
  } catch { /* An unreadable key cannot prove this device's identity. */ }

  if (!privateKey || (encrypted && !saved.encrypted)) {
    privateKey ||= generateKeyPairSync('ed25519').privateKey;
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const value = encrypted ? safeStorage.encryptString(pem).toString('base64') : pem;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await atomicWrite(file, JSON.stringify({ encrypted, value }));
    if (!encrypted) console.warn('StudyNotes device key stored without OS encryption.');
  }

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

module.exports = { loadDevice };
