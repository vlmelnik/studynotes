# StudyNotes update and statistics Worker

The app's `UPDATE_WORKER_URL` points to the deployed Worker. Windows builds use it for the daily update check after the user accepted the agreement, and fall back to GitHub when it does not answer.

## Endpoints

- `GET /v1/update?v=1.9.0-beta.5&ch=beta&os=win` returns the newer Windows installer as `{ version, name, url, size, page }` or JSON `null`. It shares the app's GitHub release selection and caches the result for each channel in the [Cloudflare Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/) for one hour per data center. The cache key contains only the channel.
- `GET /v1/stats?days=30` requires `Authorization: Bearer <STATS_TOKEN>`. It returns inclusive UTC dates `from` and `through` plus `daily` rows with `day`, `uniques`, `byVersion`, `byChannel`, and `byCountry`. Dates without samples are omitted. The range defaults to 30 days and accepts 1–365.
- `POST /v1/licence/activate` accepts `{ key, device, publicKey, timestamp, nonce, signature, idToken?, transfer? }`. It verifies the device proof and issuing signature before atomically claiming the key. The app requires agreement acceptance and offers an explicit choice between a Google account and this computer. A Google-linked key can activate on any device with the same account. A device-only key can move after 30 days from the first activation or last move. Its current device can attach a Google account. An `in_use` error includes `canTransfer` and `transferAt` (epoch milliseconds, or null for a Google-linked key).
- `POST /v1/licence/restore` accepts `{ device, publicKey, timestamp, nonce, signature, idToken }` and returns the original signed key with a fresh activation token for the verified device. The client verifies both signatures offline.
- `GET /v1/licence/revoked` returns the same `{ version, revoked, superseded }` snapshot to all installations, with a five-minute edge cache. Each superseded entry contains `{ keyId, gen }`. Revoke, unrevoke and changes to activation generations increase the version in the same D1 write. The app checks with its daily update request after agreement acceptance, ignoring any snapshot older than the one it has. Activation tokens have no expiry of their own. An expiry on the original key still applies.
- The licence admin routes require `Authorization: Bearer <ADMIN_TOKEN>`. Use the CLI below to list, inspect, revoke, unrevoke or reset a binding. Reset increments the activation generation, so previously issued tokens stop working after the next revocation check.

## Data kept

D1 stores daily totals and separate counts for app version, channel, and Cloudflare's country code. The first request from a source on a UTC day contributes to each count. D1 was chosen because one atomic SQLite write can reject duplicates and update all counts, including when requests reach different data centers at the same time.

The Worker hashes Cloudflare's connecting IP, the HTTP User-Agent, and a random daily salt with SHA-256. It stores only the UTC date and digest in its deduplication table. Raw IP addresses, raw User-Agents, and install IDs are never written by the Worker. Salts live in Workers KV and expire at the next UTC midnight, within 24 hours. An hourly UTC cron creates the salt and removes prior-day digests from the live database. Cloudflare's [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) can retain deleted digests for its recovery window. Keep Worker observability and any request logging for these routes disabled.

Counts are an estimate of daily update-check sources. The app supplies a fixed product User-Agent, so app clients sharing an IP can count as one source. IP changes can count a client twice. An update still works while the daily salt is unavailable, including around midnight while KV propagates it.

Licence D1 rows contain hashed key identifiers, signed payload hashes, device hashes or HMAC-SHA256 account hashes, and activation metadata. The original signed key (including any name embedded in its payload) is stored only when a licence is linked to a Google account so it can be restored on other devices; device-only activations do not store `signed_key`. The Worker stores no separate name or email fields. It verifies Google ID tokens against Google's JWKS and the configured client ID, and discards the raw subject and token. Account activation uses the app's built-in OAuth client. Users with an older Drive-only grant can sign in again to grant `openid`. Custom OAuth clients can still use device activation.

The device ID is SHA-256 of the installation's Ed25519 public key in DER SPKI form. The app sends no machine GUID. It creates the private key only during an explicit activation or restore when no key file exists, keeping it in the settings directory under Electron safeStorage (DPAPI on Windows). If OS encryption is unavailable when creating the identity, the app logs the plain-file fallback and keeps that identity until its key is lost. An existing encrypted key that cannot be decrypted is never replaced silently; the app reports a device-storage error so unlocking the OS keyring or restarting preserves the identity. Removing the key file makes the installation a new device. Google-linked licences can restore immediately. Device-only licences follow the usual transfer rules.

The device proof signs the action, the hashed key ID or an empty field for restore, the device ID, epoch milliseconds, a random nonce, and the submitted key hash, ID token hash and transfer choice. The Worker checks the issuing key signature and any Google ID token before recording the nonce atomically in the D1 `licence_nonces` table for twenty minutes (covering the ten-minute clock-skew window in either direction). The hourly cron prunes expired nonce rows alongside prior-day visit digests.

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

### Enable Pro activation

1. From the repository root, run `node tools/licence/make-activation-keypair.js <new-private-directory>` with a destination outside the repository. Paste `server-public.pem` into `ACTIVATION_PUBLIC_KEY` in [licence.js](../../src/main/licence.js). Stable electron-builder packaging fails until a valid Ed25519 public key is present. Keep a backup of the server signing key. Changing it invalidates existing offline activation tokens. The issuing key remains separate.
2. Set `GOOGLE_CLIENT_ID` in the local Worker config to the public built-in OAuth client ID shipped with the app. Keep Worker observability and request logging disabled.
3. From `tools/stats-worker/`, apply the activation migrations (`0002_licence_activations.sql` and `0003_licence_nonces.sql`) and provision the secrets before deployment. Use the contents of `server-private.pem` for `LICENCE_SIGNING_KEY` and independent strong random values for `LICENCE_ACCOUNT_SECRET` and `ADMIN_TOKEN`. Preserve the account secret across deployments so previously linked accounts can restore.

```sh
npx wrangler d1 migrations apply STATS_DB --remote
npx wrangler secret put LICENCE_SIGNING_KEY < /path/to/server-private.pem
npx wrangler secret put LICENCE_ACCOUNT_SECRET
npx wrangler secret put ADMIN_TOKEN
npx wrangler deploy
```

Once deployed, check the public list and verify the activation and restore flows with a dedicated test key and account. Admin commands run from the repository root. Supply the token via `ADMIN_TOKEN` or `--token-file <path>` outside the repository. Set `STUDYNOTES_LICENCE_ADMIN_URL` to target a different HTTPS Worker.

```sh
node tools/licence/admin.js list
node tools/licence/admin.js show <keyId>
node tools/licence/admin.js revoke <keyId>
node tools/licence/admin.js unrevoke <keyId>
node tools/licence/admin.js reset <keyId>
```

Use the hashed `key_id` from the admin list. To revoke before first activation, use the SHA-256 hex digest of the original issuer-assigned ID.

## Local checks

From `tools/stats-worker/`, run the offline tests with Node.js 22 or later. The tests use fake Cloudflare bindings backed by in-memory SQLite and fake GitHub responses. The dry run builds the bundle without deploying it.

```sh
node --test worker.test.mjs licence.test.mjs
npx wrangler deploy --dry-run
```
