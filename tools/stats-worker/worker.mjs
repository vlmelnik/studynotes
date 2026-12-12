import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import releases from '../../src/shared/app-releases.js';
import { createLicence } from './licence.mjs';

const { channelFor, fetchInstaller, newer } = releases;
const dayMs = 86_400_000;
const dayOf = time => new Date(time).toISOString().slice(0, 10);
const json = (status, data) => Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
const sha256 = value => createHash('sha256').update(value).digest();

async function recordVisit(request, env, day, version, channel) {
  const ip = request.headers.get('cf-connecting-ip');
  const agent = request.headers.get('user-agent');
  if (!ip || !agent) return;
  const salt = await env.STATS_SALTS.get(day);
  if (!salt) return;
  const digest = sha256(JSON.stringify([ip, agent, salt])).toString('hex');
  const country = /^[A-Z]{2}$/.test(request.cf?.country) ? request.cf.country : 'unknown';
  await env.STATS_DB.prepare('INSERT INTO daily_visit (day, digest, version, channel, country) VALUES (?, ?, ?, ?, ?)')
    .bind(day, digest, version, channel, country).run();
}

async function stats(request, env, url, now) {
  const token = env.STATS_TOKEN;
  const auth = request.headers.get('authorization') || '';
  if (!token || !timingSafeEqual(sha256(auth), sha256(`Bearer ${token}`))) {
    return new Response(null, { status: 401, headers: { 'www-authenticate': 'Bearer', 'cache-control': 'no-store' } });
  }
  const days = url.searchParams.get('days') ?? '30';
  if (!/^[1-9]\d{0,2}$/.test(days) || Number(days) > 365) return json(400, { error: 'Use 1 to 365 days.' });
  const through = dayOf(now);
  const from = dayOf(now - (Number(days) - 1) * dayMs);
  const { results } = await env.STATS_DB.prepare(
    'SELECT day, dimension, bucket, count FROM daily_counts WHERE day BETWEEN ? AND ? ORDER BY day'
  ).bind(from, through).all();
  const daily = new Map();
  for (const { day, dimension, bucket, count } of results) {
    if (!daily.has(day)) daily.set(day, { day, uniques: 0, byVersion: {}, byChannel: {}, byCountry: {} });
    const row = daily.get(day);
    if (dimension === 'total') row.uniques = count;
    else row[dimension][bucket] = count;
  }
  return json(200, { from, through, daily: [...daily.values()] });
}

export function createWorker({ fetch = globalThis.fetch, cache, now = Date.now, issuingPublicKey, shopPublicKey } = {}) {
  const licence = createLicence({ fetch, cache, now, issuingPublicKey, shopPublicKey });
  return {
    async fetch(request, env, ctx) {
      const url = new URL(request.url);
      if (url.pathname.startsWith('/v1/licence/')) return licence(request, env, ctx, url);
      if (url.pathname !== '/v1/stats' && url.pathname !== '/v1/update') return json(404, { error: 'Not found.' });
      if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } });
      if (url.pathname === '/v1/stats') {
        try { return await stats(request, env, url, now()); }
        catch { return json(503, { error: 'Statistics are temporarily unavailable.' }); }
      }

      const version = url.searchParams.get('v');
      const channel = url.searchParams.get('ch');
      if (!version || version.length > 64 || version !== version.trim() ||
          !channel || channel !== channelFor(version) || url.searchParams.get('os') !== 'win') {
        return json(400, { error: 'Invalid version, channel or OS.' });
      }
      ctx.waitUntil(recordVisit(request, env, dayOf(now()), version, channel).catch(() => {}));

      const releaseCache = cache ?? globalThis.caches?.default;
      const key = new Request(new URL(`/__release-cache/v1/${channel}`, url));
      try {
        let cached;
        try { cached = await (await releaseCache?.match(key))?.json(); } catch { /* Refill the cache. */ }
        const installer = cached === undefined ? await fetchInstaller(channel, fetch) : cached;
        if (cached === undefined && releaseCache) {
          ctx.waitUntil(releaseCache.put(key, Response.json(installer, {
            headers: { 'cache-control': 'public, max-age=3600' },
          })).catch(() => {}));
        }
        return json(200, installer && newer(installer.version, version) ? installer : null);
      } catch {
        return json(502, { error: 'GitHub releases are temporarily unavailable.' });
      }
    },

    async scheduled(_controller, env) {
      const time = now();
      const day = dayOf(time);
      const expiresAt = (Date.parse(day) + dayMs) / 1000;
      // Only the hourly cron writes salts. Requests skip counting while the new salt propagates.
      if (expiresAt - time / 1000 >= 60 && !await env.STATS_SALTS.get(day)) {
        await env.STATS_SALTS.put(day, randomBytes(32).toString('hex'), { expiration: expiresAt });
      }
      await env.STATS_DB.prepare('DELETE FROM daily_dedup WHERE day < ?').bind(day).run();
      await env.STATS_DB.prepare('DELETE FROM licence_nonces WHERE expires_at <= ?').bind(time).run();
    },
  };
}

export default createWorker();
