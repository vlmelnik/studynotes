# StudyNotes Pro maintainer CLI

Run `node tools/licence/admin.js` from the repository root with one of the commands below.

| Command | Result |
| --- | --- |
| `make <private.pem> <new.csv> --count N` | Create 1–9999 unnamed keys offline. |
| `make <private.pem> <new.csv> --names <names.txt>` | Create one key per nonempty UTF-8 line. Both modes accept `--expires YYYY-MM-DD`. |
| `list`, `orders`, `totals` | Show activation records, order history or counts. Dates use UTC. |
| `show <key>` | Inspect an activation. |
| `revoke <key>`, `unrevoke <key>`, `reset <key>` | Block a key, lift a block (also after a refund, for a won dispute) or clear its binding. Reset invalidates earlier generations on refresh. |
| `check [--issuer <private.pem>]` | Compare deployment fingerprints with this app, optionally checking the local issuer too. Report migration level, binding and secret presence. While the shop is closed the Worker has no shop signer and `keys.shop` is `null`. |

Keep issuer files and CSV output outside the checkout. The CSV contains usable keys and will never overwrite an existing file. Use the original offline issuer for batches. Never upload it to the Worker.

Online commands require `ADMIN_TOKEN` or `--token-file <path>`. Override the HTTPS origin with `STUDYNOTES_LICENCE_ADMIN_URL`. A key argument accepts a hashed ID or signed key text, verified and hashed locally. Prefer the ID on systems that save command history. The Worker audits successful mutations. It stores no admin token in D1.

See [Worker setup](../stats-worker/README.md#upgrade-an-existing-deployment) for migration, shop account, product, webhook and release steps.
