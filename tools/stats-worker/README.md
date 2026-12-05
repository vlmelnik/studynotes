# StudyNotes update and statistics Worker

The app's `UPDATE_WORKER_URL` points to the deployed Worker. Windows builds use it for the daily update check after the user accepted the agreement, and fall back to GitHub when it does not answer.

## Endpoints

- `GET /v1/update?v=1.9.0-beta.5&ch=beta&os=win` returns the newer Windows installer as `{ version, name, url, size, page }` or JSON `null`. It shares the app's GitHub release selection and caches the result for each channel in the [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) for one hour per data center. The cache key contains only the channel.
- `GET /v1/stats?days=30` requires `Authorization: Bearer <STATS_TOKEN>`. It returns inclusive UTC dates `from` and `through` plus `daily` rows with `day`, `uniques`, `byVersion`, `byChannel`, and `byCountry`. Dates without samples are omitted. The range defaults to 30 days and accepts 1–365.

## Data kept

D1 stores daily totals and separate counts for app version, channel, and Cloudflare's country code. The first request from a source on a UTC day contributes to each count. D1 was chosen because one atomic SQLite write can reject duplicates and update all counts, including when requests reach different data centers at the same time.

The Worker hashes Cloudflare's connecting IP, the HTTP User-Agent, and a random daily salt with SHA-256. It stores only the UTC date and digest in its deduplication table. Raw IP addresses, raw User-Agents, and install IDs are never written by the Worker. Salts live in Workers KV and expire at the next UTC midnight, within 24 hours. An hourly UTC cron creates the salt and removes prior-day digests from the live database. Cloudflare's [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) can retain deleted digests for its recovery window. Keep Worker observability and any request logging for these routes disabled.

Counts are an estimate of daily update-check sources. The app supplies a fixed product User-Agent, so app clients sharing an IP can count as one source. IP changes can count a client twice. An update still works while the daily salt is unavailable, including around midnight while KV propagates it.

## Setup for the maintainer

From `tools/stats-worker/`, authenticate with `npx wrangler login` and create the bindings.

```sh
npx wrangler d1 create studynotes-stats
npx wrangler kv namespace create studynotes-stats-salts
```

In your local `wrangler.jsonc`, replace the D1 and KV placeholders with the returned IDs. Use `STATS_DB` and `STATS_SALTS` as the binding names. Keep the populated config local. Apply the migration, enter a strong token when Wrangler prompts, and deploy.

```sh
npx wrangler d1 migrations apply STATS_DB --remote
npx wrangler secret put STATS_TOKEN
npx wrangler deploy
```

After the first hourly trigger, check both endpoints on the deployed HTTPS origin. Set `UPDATE_WORKER_URL` in [app-update.js](../../src/main/app-update.js) to that origin when ready to route Windows builds through it.

## Local checks

From `tools/stats-worker/`, run the offline tests with Node.js 22 or later. The tests use fake Cloudflare bindings backed by in-memory SQLite and fake GitHub responses. The dry run builds the bundle without deploying it.

```sh
node --test worker.test.mjs
npx wrangler deploy --dry-run
```
