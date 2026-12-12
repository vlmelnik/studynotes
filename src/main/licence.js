'use strict';
// Offline verification. The maintainer keeps the original issuing key offline.
// Optional shop orders use an independent signer on the Worker.
const crypto = require('crypto');
const { readKey, licenceState } = require('../shared/licence');

// Ed25519, SPKI PEM. Replacing it invalidates every key made so far.
// (no environment override: anyone could set their own key)
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA3xaoWhdwpGnqoTyKodBczVSHlNMJUQGEjKKSAOpOtvk=
-----END PUBLIC KEY-----`;

// Separate Ed25519 SPKI for keys the shop makes. The shop opens only when the Worker
// holds its private half and the shop settings; empty disables the shop for good.
const SHOP_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA46acKhWP0o6IZZtOyfknVWzuzLM7FM26L7ynletRG7U=
-----END PUBLIC KEY-----`;

// Ed25519, SPKI PEM: checks the activation tokens the licence server signs
// (worker secret LICENCE_SIGNING_KEY). Replacing it invalidates every activation.
const ACTIVATION_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAk7l6cZEujUysME4LmCj7ZmSRHBYeMMR1xrosUOAdeaY=
-----END PUBLIC KEY-----`;
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function fingerprint(pem, privateKey = false) {
  try {
    const key = crypto.createPublicKey(privateKey ? crypto.createPrivateKey(pem) : pem);
    if (key.asymmetricKeyType === 'ed25519') return hash(key.export({ type: 'spki', format: 'der' }));
  } catch { /* Missing or malformed. */ }
  return null;
}

function keyId(key) {
  const id = readKey(key)?.payload.id;
  return typeof id === 'string' && id ? hash(id) : null;
}

function verifySignature(data, sig, publicKey) {
  return crypto.verify(null, Buffer.from(data), publicKey, Buffer.from(sig, 'base64url'));
}

function verify(key, publicKey = [PUBLIC_KEY, SHOP_PUBLIC_KEY]) {
  const k = readKey(key);
  if (!k) return false;
  return [publicKey].flat().some(pub => {
    if (!pub) return false;
    try { return verifySignature(k.data, k.sig, pub); } catch { return false; }
  });
}

// Only this digest travels through checkout. Knowing even the local reference
// isn't enough to claim the order without the originating device's signature.
const purchaseId = (reference, device) => hash(reference + ':' + device);

function verifyActivation(token, publicKey = ACTIVATION_PUBLIC_KEY) {
  if (typeof token !== 'string' || token.length > 1024 || !/^[\w-]+\.[\w-]+$/.test(token)) return null;
  const [data, sig] = token.split('.');
  try {
    if (!verifySignature(data, sig, publicKey)) return null;
    const p = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (p?.v !== 1 || !isHash(p.keyId) || !isHash(p.device) ||
        !Number.isSafeInteger(p.issued) || p.issued < 0 ||
        !Number.isSafeInteger(p.gen) || p.gen < 0) return null;
    return p;
  } catch { return null; }
}

function validRevocations(list) {
  return Number.isSafeInteger(list?.version) && list.version >= 0 &&
    Array.isArray(list.revoked) && list.revoked.every(isHash) &&
    Array.isArray(list.superseded) && list.superseded.every(p => isHash(p?.keyId) &&
      Number.isSafeInteger(p.gen) && p.gen > 0);
}

function acceptsRevocations(next, previous) {
  return validRevocations(next) && next.version >= (previous?.version ?? 0);
}

function proofMessage(route, body) {
  const { key, device, timestamp, nonce, idToken, transfer } = body;
  return Buffer.from(JSON.stringify(['StudyNotes licence proof v1', route, keyId(key) || '', device, timestamp, nonce,
    typeof key === 'string' ? hash(key) : '', typeof idToken === 'string' ? hash(idToken) : '', transfer === true,
    ...(route === 'claim' ? [body.reference] : [])]));
}

function state({ version, key, issuingKey, token, activationKey, device, revocations, accountBound }) {
  const eligibility = licenceState({ version, key, verified: verify(key, issuingKey) });
  if (eligibility.reason !== 'key') return eligibility;
  const id = keyId(key);
  const activation = verifyActivation(token, activationKey);
  if (!activation || activation.keyId !== id) {
    return { pro: false, reason: 'activation_required' };
  }
  if (activation.device !== device) return { pro: false, reason: 'device_changed' };
  if (revocations?.revoked?.includes(id)) return { pro: false, reason: 'revoked' };
  if (revocations?.superseded?.some(p => p.keyId === id && p.gen > activation.gen)) {
    return { pro: false, reason: 'superseded' };
  }
  return { ...eligibility, reason: 'activated', accountBound: accountBound === true };
}

module.exports = { verify, verifyActivation, state, keyId, hash, isHash, acceptsRevocations, proofMessage,
  PUBLIC_KEY, SHOP_PUBLIC_KEY, ACTIVATION_PUBLIC_KEY, purchaseId, fingerprint };
