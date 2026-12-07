'use strict';
// StudyNotes Pro keys (dev-notes/spec-licensing.md, architecture-review step 2).
// A key is "SNPRO-<payload>.<signature>", both base64url; the payload is JSON
// { v: 1, id, name, features: ['pro'], issued: 'YYYY-MM-DD', expires?: 'YYYY-MM-DD' }
// signed with the maintainer's private Ed25519 key (never in this repository).
// The signature is checked in the main process (src/main/licence.js); this file
// only reads keys and decides – pure, no DOM, no Node.

const PREFIX = 'SNPRO-';

const b64urlToText = (s) => {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  // atob exists in browsers and in Node ≥ 16
  return decodeURIComponent(escape(atob(b64)));
};

/** "SNPRO-…" → { payload, data (the signed text), sig (base64url) } or null. Spaces and line breaks are ignored. */
function readKey(key) {
  const s = String(key || '').replace(/\s+/g, '');
  if (!s.startsWith(PREFIX)) return null;
  const [data, sig, extra] = s.slice(PREFIX.length).split('.');
  if (!data || !sig || extra !== undefined || !/^[\w-]+$/.test(data) || !/^[\w-]+$/.test(sig)) return null;
  let payload;
  try { payload = JSON.parse(b64urlToText(data)); } catch { return null; }
  if (!payload || payload.v !== 1 || !Array.isArray(payload.features)) return null;
  return { payload, data, sig };
}

/** A test build (1.9.0-beta.6, …-rc.1): everything is open, no key needed. */
function isTestBuild(version) { return /^\d+\.\d+\.\d+-/.test(String(version || '')); }

/**
 * The issuing key's eligibility. The desktop host also checks online activation.
 * → { pro, reason, name, expires }
 */
function licenceState({ version, key, verified, today = new Date().toISOString().slice(0, 10) }) {
  if (isTestBuild(version)) return { pro: true, reason: 'test build' };
  const k = readKey(key);
  if (!k) return { pro: false, reason: key ? 'not a StudyNotes Pro key' : 'no key' };
  if (!verified) return { pro: false, reason: 'the key is not signed by StudyNotes' };
  const p = k.payload;
  if (typeof p.id !== 'string' || !p.id || p.id.length > 128) return { pro: false, reason: 'invalid key ID' };
  if (p.expires !== undefined && (typeof p.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(p.expires))) {
    return { pro: false, reason: 'invalid expiry date' };
  }
  if (p.expires && p.expires < today) return { pro: false, reason: `the key expired on ${p.expires}`, name: p.name };
  if (!p.features.includes('pro')) return { pro: false, reason: 'the key does not include Pro', name: p.name };
  return { pro: true, reason: 'key', name: p.name || '', expires: p.expires || '' };
}

module.exports = { PREFIX, readKey, isTestBuild, licenceState };
