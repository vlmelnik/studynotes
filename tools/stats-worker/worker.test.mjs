import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { createWorker } from './worker.mjs';

const migrations = ['0001_daily_stats.sql', '0002_licence_activations.sql', '0003_licence_nonces.sql']
  .map(name => readFileSync(new URL('./migrations/' + name, import.meta.url), 'utf8'));
const release = (tag, flags) => ({
  tag_name: tag,
  html_url: `https://example.test/releases/tag/${tag}`,
  assets: [{ name: `StudyNotes-Setup-${tag}.exe`, browser_download_url: 'https://example.test/installer', size: 100 }],
  ...flags,
});

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const sql of migrations) db.exec(sql);
  const salts = new Map();
  const cached = new Map();
  const upstream = [];
  let time = Date.parse('2026-01-02T00:00:00Z');
  let failUpstream = false;
  const env = {
    STATS_TOKEN: 'test-only',
    STATS_SALTS: {
      get: async key => salts.get(key)?.options.expiration > time / 1000 ? salts.get(key).value : null,
      put: async (key, value, options) => { salts.set(key, { value, options }); },
    },
    STATS_DB: {
      prepare: sql => ({ bind: (...args) => ({
        run: async () => db.prepare(sql).run(...args),
        all: async () => ({ results: db.prepare(sql).all(...args) }),
      }) }),
    },
  };
  const worker = createWorker({
    now: () => time,
    fetch: async url => {
      upstream.push(url);
      if (failUpstream) return new Response(null, { status: 503 });
      return Response.json(url.endsWith('/latest') ? release('v1.9.0') : [
        release('v2.0.0-beta.2', { prerelease: true }),
        release('v99.0.0', { draft: true }),
        release('v2.0.0-beta.10', { prerelease: true }),
        release('v1.9.0'),
      ]);
    },
    cache: {
      match: async key => cached.get(key.url)?.clone(),
      put: async (key, response) => { cached.set(key.url, response); },
    },
  });
  const call = async (path, { ip, agent, country, auth, method } = {}) => {
    const request = new Request(`https://updates.example.test${path}`, { method, headers: {
      ...(ip && { 'cf-connecting-ip': ip }), ...(agent && { 'user-agent': agent }), ...(auth && { authorization: auth }),
    } });
    request.cf = { country };
    const pending = [];
    const response = await worker.fetch(request, env, { waitUntil: job => pending.push(job) });
    await Promise.all(pending);
    return response;
  };
  return {
    call, env, db, salts, cached, upstream,
    schedule: () => worker.scheduled({}, env),
    setTime: value => { time = Date.parse(value); },
    failUpstream: () => { failUpstream = true; },
  };
}

const stableUpdate = '/v1/update?v=1.8.0&ch=stable&os=win';
const betaUpdate = '/v1/update?v=2.0.0-beta.1&ch=beta&os=win';
const authorized = { auth: 'Bearer test-only' };

test('the Worker caches each channel for an hour and compares with the running version', async t => {
  const { call, upstream, cached } = fixture(t);
  const stable = await call(stableUpdate);
  assert.equal(stable.headers.get('cache-control'), 'no-store');
  assert.equal((await stable.json()).version, '1.9.0');
  assert.equal(await (await call(stableUpdate.replace('1.8.0', '1.9.0'))).json(), null);
  assert.equal((await (await call(betaUpdate)).json()).version, '2.0.0-beta.10');
  assert.equal(await (await call(betaUpdate.replace('beta.1', 'rc.1'))).json(), null);
  assert.deepEqual(upstream.map(url => url.split('/releases')[1]), ['/latest', '?per_page=10']);
  assert.deepEqual([...cached.keys()].map(url => new URL(url).pathname), ['/__release-cache/v1/stable', '/__release-cache/v1/beta']);
  for (const response of cached.values()) assert.equal(response.headers.get('cache-control'), 'public, max-age=3600');
});

test('the Worker validates routes and leaves an upstream error uncached', async t => {
  const { call, failUpstream, cached, upstream } = fixture(t);
  for (const path of ['/v1/update', stableUpdate.replace('stable', 'beta'), stableUpdate.replace('win', 'linux')]) {
    assert.equal((await call(path)).status, 400);
  }
  assert.equal((await call('/missing')).status, 404);
  assert.equal((await call(stableUpdate, { method: 'POST' })).status, 405);
  assert.equal(upstream.length, 0);
  failUpstream();
  assert.equal((await call(stableUpdate)).status, 502);
  assert.equal(cached.size, 0);
});

test('daily counting deduplicates across dimensions and resets without storing source fields', async t => {
  const { call, db, salts, schedule, setTime } = fixture(t);
  const visitor = { ip: '192.0.2.1', agent: 'StudyNotes', country: 'DE' };
  await call(stableUpdate, visitor); // before the first salt
  await schedule();
  const firstSalt = salts.get('2026-01-02');
  assert.equal(firstSalt.options.expiration, Date.parse('2026-01-03T00:00:00Z') / 1000);
  await schedule();
  assert.equal(salts.get('2026-01-02').value, firstSalt.value);
  await Promise.all([call(stableUpdate, visitor), call(stableUpdate, visitor)]);
  await call(betaUpdate, { ...visitor, country: 'US' });
  await call(betaUpdate, { ...visitor, agent: 'Another UA', country: 'ZZ' });
  await call(stableUpdate, { ...visitor, ip: '192.0.2.2', country: undefined });
  await call(stableUpdate, { ...visitor, ip: undefined });
  const keys = db.prepare('SELECT * FROM daily_dedup').all();
  assert.equal(keys.length, 3);
  for (const key of keys) {
    assert.deepEqual(Object.keys(key), ['day', 'digest']);
    assert.match(key.digest, /^[a-f0-9]{64}$/);
  }
  setTime('2026-01-03T00:00:00Z');
  await schedule();
  await call(stableUpdate, visitor);
  assert.equal(await call('/v1/stats', authorized).then(r => r.status), 200);
  const report = await (await call('/v1/stats?days=2', authorized)).json();
  assert.deepEqual(report, {
    from: '2026-01-02', through: '2026-01-03', daily: [
      { day: '2026-01-02', uniques: 3, byVersion: { '1.8.0': 2, '2.0.0-beta.1': 1 },
        byChannel: { stable: 2, beta: 1 }, byCountry: { DE: 1, ZZ: 1, unknown: 1 } },
      { day: '2026-01-03', uniques: 1, byVersion: { '1.8.0': 1 }, byChannel: { stable: 1 }, byCountry: { DE: 1 } },
    ],
  });
  const [nextKey] = db.prepare('SELECT * FROM daily_dedup').all();
  assert.equal(nextKey.day, '2026-01-03');
  assert.ok(keys.every(key => key.digest !== nextKey.digest));
  assert.equal((await (await call('/v1/stats?days=1', authorized)).json()).daily.length, 1);
});

test('statistics require a configured bearer token and a valid range', async t => {
  const { call, env } = fixture(t);
  for (const auth of [undefined, 'test-only', 'Bearer incorrect']) {
    const response = await call('/v1/stats', { auth });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer');
  }
  assert.equal((await call('/v1/stats?days=366', authorized)).status, 400);
  assert.equal((await call('/v1/stats?days=0', authorized)).status, 400);
  const response = await call('/v1/stats', authorized);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { from: '2025-12-04', through: '2026-01-02', daily: [] });
  delete env.STATS_TOKEN;
  assert.equal((await call('/v1/stats', authorized)).status, 401);
});

test('statistics storage failures leave update checks available', async t => {
  const { call, env, schedule } = fixture(t);
  await schedule();
  env.STATS_DB.prepare = () => { throw new Error('D1 unavailable'); };
  const update = await call(stableUpdate, { ip: '192.0.2.1', agent: 'StudyNotes' });
  assert.equal((await update.json()).version, '1.9.0');
  assert.equal((await call('/v1/stats', authorized)).status, 503);
});
