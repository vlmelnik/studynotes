import { createHmac, createPrivateKey, createPublicKey, sign, verify as verifySignature, timingSafeEqual } from 'node:crypto';
import licence from '../../src/main/licence.js';
import shared from '../../src/shared/licence.js';

const { verify, keyId, hash, isHash, proofMessage, PUBLIC_KEY } = licence;
const { readKey, licenceState } = shared;
const prefix = '/v1/licence/';
const transferDelay = 30 * 86_400_000;
const proofWindow = 10 * 60_000;
const adminFields = 'key_id, key_hash, account, device, created, last_transfer, revoked, gen, expires';
const json = (status, data, cache = 'no-store') =>
  Response.json(data, { status, headers: { 'cache-control': cache } });
const problem = (status, code, details) => json(status, { code, ...details });
const dayOf = time => new Date(time).toISOString().slice(0, 10);
const decode = data => JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));

function googleAccounts(fetch, now) {
  let jwks;
  let expires = 0;
  let fetched = 0;
  let pending;
  async function keys() {
    pending ??= (async () => {
      const response = await fetch('https://www.googleapis.com/oauth2/v3/certs', {
        redirect: 'error', signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('Google JWKS unavailable');
      const parsed = await response.json();
      if (!Array.isArray(parsed?.keys)) throw new Error('Google JWKS unavailable');
      jwks = parsed.keys;
      fetched = now();
      const maxAge = /max-age=(\d+)/i.exec(response.headers.get('cache-control') || '');
      expires = fetched + Math.max(60, Math.min(Number(maxAge?.[1] || 300), 3600)) * 1000;
    })().finally(() => { pending = undefined; });
    await pending;
  }
  return async (token, env) => {
    if (!env.GOOGLE_CLIENT_ID || !env.LICENCE_ACCOUNT_SECRET) throw new Error('Google activation is not configured');
    if (typeof token !== 'string' || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return null;
    const [header, payload, signature] = token.split('.');
    let h, p;
    try { h = decode(header); p = decode(payload); } catch { return null; }
    if (h?.alg !== 'RS256' || typeof h.kid !== 'string' || !h.kid ||
        !['https://accounts.google.com', 'accounts.google.com'].includes(p?.iss) ||
        p.aud !== env.GOOGLE_CLIENT_ID || !Number.isSafeInteger(p.exp) || p.exp <= now() / 1000 ||
        (p.azp !== undefined && p.azp !== env.GOOGLE_CLIENT_ID) ||
        typeof p.sub !== 'string' || !p.sub || p.sub.length > 255) return null;
    if (!jwks || now() >= expires || (!jwks.some(k => k.kid === h.kid) && now() - fetched >= 60_000)) await keys();
    const jwk = jwks.find(k => k.kid === h.kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256'));
    if (!jwk || !verifySignature('RSA-SHA256', Buffer.from(`${header}.${payload}`),
      createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) return null;
    return createHmac('sha256', env.LICENCE_ACCOUNT_SECRET).update(p.sub).digest('hex');
  };
}

function activation(row, device, time, signer) {
  const data = Buffer.from(JSON.stringify({ v: 1, keyId: row.key_id, device, issued: time, gen: row.gen })).toString('base64url');
  return {
    token: data + '.' + sign(null, Buffer.from(data), signer).toString('base64url'),
    accountBound: !!row.account,
  };
}

function validProof(route, body, time) {
  const { device, publicKey, timestamp, nonce, signature } = body;
  if (!isHash(device) || typeof publicKey !== 'string' || !/^[\w-]{59}$/.test(publicKey) ||
      typeof signature !== 'string' || !/^[\w-]{86}$/.test(signature) ||
      typeof nonce !== 'string' || !/^[a-f0-9]{32}$/.test(nonce) ||
      !Number.isSafeInteger(timestamp) || Math.abs(time - timestamp) > proofWindow) return false;
  try {
    const der = Buffer.from(publicKey, 'base64url');
    const pub = createPublicKey({ key: der, type: 'spki', format: 'der' });
    return pub.asymmetricKeyType === 'ed25519' && der.equals(pub.export({ type: 'spki', format: 'der' })) &&
      hash(der) === device && verifySignature(null, proofMessage(route, body), pub, Buffer.from(signature, 'base64url'));
  } catch { return false; }
}

// The conditional write is atomic across devices and Worker instances.
const claim = `
  INSERT INTO activations (key_id, key_hash, account, device, created, expires, signed_key)
  VALUES (?1, ?2, ?3, CASE WHEN ?3 IS NULL THEN ?4 ELSE NULL END, ?5, ?6, CASE WHEN ?3 IS NOT NULL THEN ?9 ELSE NULL END)
  ON CONFLICT(key_id) DO UPDATE SET
    key_hash = excluded.key_hash,
    signed_key = CASE WHEN COALESCE(activations.account, excluded.account) IS NOT NULL
      THEN COALESCE(activations.signed_key, excluded.signed_key) ELSE NULL END,
    created = CASE WHEN activations.key_hash IS NULL THEN excluded.created ELSE activations.created END,
    expires = excluded.expires,
    account = COALESCE(activations.account, excluded.account),
    device = CASE WHEN excluded.account IS NULL THEN ?4 ELSE NULL END,
    gen = activations.gen + (activations.device IS NOT NULL AND activations.device <> ?4),
    last_transfer = CASE WHEN excluded.account IS NULL AND (activations.device IS NULL OR activations.device <> ?4)
      THEN excluded.created ELSE activations.last_transfer END
  WHERE NOT activations.revoked AND (activations.key_hash IS NULL OR activations.key_hash = excluded.key_hash)
    AND (
      activations.account = excluded.account OR
      (activations.account IS NULL AND (activations.device IS NULL OR activations.device = ?4
        OR (?7 = 1 AND COALESCE(activations.last_transfer, activations.created) <= ?8)))
    )
  RETURNING key_id, account, gen
`;

async function admin(request, env, db, route, time) {
  const auth = request.headers.get('authorization') || '';
  if (!env.ADMIN_TOKEN || !timingSafeEqual(Buffer.from(hash(auth)), Buffer.from(hash(`Bearer ${env.ADMIN_TOKEN}`)))) {
    return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer', 'cache-control': 'no-store' } });
  }
  if (route === 'admin' && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT ${adminFields} FROM activations ORDER BY created, key_id`).all();
    return json(200, results);
  }
  const [, id, command] = route.split('/');
  if (!isHash(id) || route !== `admin/${id}${command ? '/' + command : ''}`) return problem(404, 'not_found');
  let row;
  if (!command && request.method === 'GET') {
    row = await db.prepare(`SELECT ${adminFields} FROM activations WHERE key_id = ?`).bind(id).first();
  } else if (command === 'revoke' && request.method === 'POST') {
    row = await db.prepare(`INSERT INTO activations (key_id, created, revoked) VALUES (?, ?, 1)
      ON CONFLICT(key_id) DO UPDATE SET revoked = 1 RETURNING ${adminFields}`).bind(id, time).first();
  } else if (command === 'unrevoke' && request.method === 'POST') {
    row = await db.prepare(`UPDATE activations SET revoked = 0 WHERE key_id = ? RETURNING ${adminFields}`).bind(id).first();
  } else if (command === 'reset' && request.method === 'POST') {
    row = await db.prepare(`UPDATE activations SET device = NULL, account = NULL, last_transfer = NULL, signed_key = NULL,
      gen = gen + 1 WHERE key_id = ? RETURNING ${adminFields}`).bind(id).first();
  } else return problem(404, 'not_found');
  return row ? json(200, row) : problem(404, 'not_found');
}

async function rememberProof(db, { device, nonce }, time) {
  // A client clock can be ten minutes ahead at first use; keep the nonce through the full skew window.
  const row = await db.prepare(
    'INSERT INTO licence_nonces (device, nonce, expires_at) VALUES (?, ?, ?) ON CONFLICT (device, nonce) DO NOTHING RETURNING 1'
  ).bind(device, nonce, time + 2 * proofWindow).first();
  return Boolean(row);
}

export function createLicence({ fetch, cache, now, issuingPublicKey = PUBLIC_KEY }) {
  const accountFor = googleAccounts(fetch, now);
  return async (request, env, ctx, url) => {
    const route = url.pathname.slice(prefix.length);
    if (!['revoked', 'activate', 'restore', 'admin'].includes(route) && !route.startsWith('admin/')) {
      return problem(404, 'not_found');
    }
    try {
      const db = env.STATS_DB;
      const time = now();
      if (route.startsWith('admin')) return await admin(request, env, db, route, time);
      const method = route === 'revoked' ? 'GET' : 'POST';
      if (request.method !== method) return new Response(null, { status: 405, headers: { allow: method } });
      if (route === 'revoked') {
        const edge = cache ?? globalThis.caches?.default;
        const cacheKey = new Request(new URL('/__licence-cache/v2/revoked', url));
        const cached = await edge?.match(cacheKey).catch(() => undefined);
        if (cached) return cached;
        const { results } = await db.prepare(`SELECT version, key_id, revoked, gen FROM licence_snapshot
          LEFT JOIN activations ON revoked OR gen > 0 WHERE id = 1`).all();
        const response = json(200, {
          version: results[0].version,
          revoked: results.filter(r => r.revoked).map(r => r.key_id),
          superseded: results.filter(r => r.gen > 0).map(r => ({ keyId: r.key_id, gen: r.gen })),
        }, 'public, max-age=300');
        if (edge) ctx.waitUntil(edge.put(cacheKey, response.clone()).catch(() => {}));
        return response;
      }

      const body = await request.json().catch(() => null);
      if (!body || (typeof body.key === 'string' && body.key.length > 4096) ||
          (typeof body.idToken === 'string' && body.idToken.length > 8192) ||
          !validProof(route, body, time)) return problem(400, 'invalid_device');
      const { device, idToken, key, transfer } = body;
      if (route === 'activate' && (typeof key !== 'string' || key.length > 4096 ||
          !licenceState({ key, verified: verify(key, issuingPublicKey), today: dayOf(time) }).pro)) return problem(400, 'invalid_key');
      const account = idToken === undefined ? null : await accountFor(idToken, env);
      if (!account && (idToken !== undefined || route === 'restore')) return problem(401, 'google_sign_in');
      const signer = createPrivateKey(env.LICENCE_SIGNING_KEY);
      if (signer.asymmetricKeyType !== 'ed25519') throw new Error('Expected an Ed25519 activation key');
      if (!await rememberProof(db, body, time)) return problem(409, 'replayed_request');

      if (route === 'restore') {
        const row = await db.prepare(`SELECT * FROM activations WHERE account = ? AND NOT revoked
          AND (expires IS NULL OR expires >= ?) ORDER BY created DESC, key_id LIMIT 1`).bind(account, dayOf(time)).first();
        if (!row) {
          const revoked = await db.prepare('SELECT key_id FROM activations WHERE account = ? AND revoked LIMIT 1').bind(account).first();
          return revoked ? problem(403, 'revoked') : problem(404, 'no_licence');
        }
        return json(200, { key: row.signed_key, ...activation(row, device, time, signer) });
      }

      const id = keyId(key);
      const { data, payload } = readKey(key);
      const row = await db.prepare(claim)
        .bind(id, hash(data), account, device, time, payload.expires || null, Number(transfer === true),
          time - transferDelay, account ? key.replace(/\s+/g, '') : null).first();
      if (row) return json(200, activation(row, device, time, signer));
      const existing = await db.prepare(`SELECT ${adminFields} FROM activations WHERE key_id = ?`).bind(id).first();
      if (existing?.revoked) return problem(403, 'revoked');
      if (!existing || existing.key_hash !== hash(data)) return problem(409, 'invalid_key');
      const transferAt = existing.device ? (existing.last_transfer ?? existing.created) + transferDelay : null;
      return problem(409, 'in_use', { transferAt, canTransfer: transferAt !== null && time >= transferAt });
    } catch {
      return problem(503, 'offline');
    }
  };
}
