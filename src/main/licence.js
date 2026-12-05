'use strict';
// Checks the signature of a StudyNotes Pro key (offline) with the public key
// below. The private key that makes keys is only on the maintainer's PC
// (tools/licence/make-key.js); a key cannot be made from this file.
const crypto = require('crypto');
const { readKey, licenceState } = require('../shared/licence');

// Ed25519, SPKI PEM. Replacing it invalidates every key made so far.
// (no environment override: anyone could set their own key)
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA3xaoWhdwpGnqoTyKodBczVSHlNMJUQGEjKKSAOpOtvk=
-----END PUBLIC KEY-----`;

function verify(key, publicKey = PUBLIC_KEY) {
  const k = readKey(key);
  if (!k) return false;
  try {
    const sig = Buffer.from(k.sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return crypto.verify(null, Buffer.from(k.data), crypto.createPublicKey(publicKey), sig);
  } catch { return false; }
}

/** The licence state for the app (version from app.getVersion(), key from the settings). */
function state(version, key, publicKey) {
  return licenceState({ version, key, verified: verify(key, publicKey) });
}

module.exports = { verify, state, PUBLIC_KEY };
