#!/usr/bin/env node
'use strict';
const { readFileSync, writeFileSync } = require('node:fs');
const { UPDATE_WORKER_URL } = require('../../src/main/app-update');
const { keyId, verify, isHash, fingerprint, PUBLIC_KEY, SHOP_PUBLIC_KEY, ACTIVATION_PUBLIC_KEY } = require('../../src/main/licence');
const { makeKey } = require('./issue');

const usage = 'Usage: admin.js list|orders|totals|check [--issuer <private.pem>] | show|reset|revoke|unrevoke <key or hash> ' +
  '[--token-file <path>] | make <private.pem> <new.csv> (--count N | --names <file>) [--expires YYYY-MM-DD]';

function makeBatch([file, out, mode, value, flag, expires, ...extra], issuer) {
  if (!file || !out || !value || extra.length || (flag && (flag !== '--expires' || !expires))) throw new Error(usage);
  if (expires && (!/^\d{4}-\d\d-\d\d$/.test(expires) || !Number.isFinite(Date.parse(expires)) ||
      new Date(expires).toISOString().slice(0, 10) !== expires)) throw new Error('Invalid expiry date.');
  let names;
  if (mode === '--count' && /^[1-9]\d{0,3}$/.test(value)) names = Array(Number(value)).fill('');
  else if (mode === '--names') names = readFileSync(value, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!names?.length || names.length > 9999) throw new Error(usage);
  const pem = readFileSync(file, 'utf8');
  if (!fingerprint(issuer) || fingerprint(pem, true) !== fingerprint(issuer)) throw new Error('Issuer does not match the app.');
  const rows = ['name,expires,key'];
  for (const name of names) {
    const key = makeKey(pem, { name, expires });
    if (key.length > 4096) throw new Error('A name is too long to activate.');
    // Neutralize spreadsheet formulas in the display column only.
    const safe = name.replace(/^[=+@-]/, "'$&").replace(/"/g, '""');
    rows.push(`"${safe}",${expires || ''},${key}`);
  }
  writeFileSync(out, rows.join('\r\n') + '\r\n', { flag: 'wx', mode: 0o600 });
  return { created: names.length };
}

function readable(row) {
  for (const field of ['created', 'last_transfer', 'last_release', 'refunded']) {
    if (Number.isSafeInteger(row[field])) row[field] = new Date(row[field]).toISOString();
  }
  return row;
}

async function main([command, ...args], { env = process.env, fetch = globalThis.fetch,
  issuer = PUBLIC_KEY, activation = ACTIVATION_PUBLIC_KEY, shop = SHOP_PUBLIC_KEY } = {}) {
  if (command === 'make') return makeBatch(args, issuer);
  let route = '/v1/licence/admin';
  const write = ['revoke', 'unrevoke', 'reset'].includes(command);
  if (write || command === 'show') {
    const value = args.shift();
    const id = isHash(value) ? value : verify(value, [issuer, shop]) && keyId(value);
    if (!id) throw new Error('Expected a signed Pro key or its hashed ID.');
    route += '/' + id + (write ? '/' + command : '');
  } else if (['orders', 'totals', 'check'].includes(command)) route += '/' + command;
  else if (command !== 'list') throw new Error(usage);

  let token = env.ADMIN_TOKEN, localIssuer;
  while (args.length) {
    const flag = args.shift(), file = args.shift();
    if (!file) throw new Error(usage);
    if (flag === '--token-file') token = readFileSync(file, 'utf8');
    else if (flag === '--issuer' && command === 'check') localIssuer = readFileSync(file, 'utf8');
    else throw new Error(usage);
  }
  if (!token?.trim()) throw new Error('Set ADMIN_TOKEN or pass --token-file <path>.');
  const url = new URL(route, env.STUDYNOTES_LICENCE_ADMIN_URL || UPDATE_WORKER_URL);
  if (url.protocol !== 'https:') throw new Error('The licence admin endpoint requires HTTPS.');
  const response = await fetch(url, { method: write ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${token.trim()}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Licence admin request failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (command !== 'check') return Array.isArray(data) ? data.map(readable) : readable(data);

  const keys = {
    issuer: !!data.issuer && data.issuer === fingerprint(issuer),
    activation: !!data.activation && data.activation === fingerprint(activation),
    // null: not on the Worker yet – the app knows the public half before the shop opens
    shop: !data.secrets.LICENCE_SHOP_SIGNING_KEY ? null : !!data.shop && data.shop === fingerprint(shop),
    localIssuer: localIssuer === undefined ? null : !!localIssuer && fingerprint(localIssuer, true) === fingerprint(issuer),
  };
  const { migration, secrets, google, rateLimit, shopEnabled } = data;
  const ok = migration === 4 && google && rateLimit && secrets.LICENCE_SIGNING_KEY && secrets.LICENCE_ACCOUNT_SECRET &&
    !Object.values(keys).includes(false) && (!secrets.LICENCE_SHOP_SIGNING_KEY || shopEnabled);
  return { ok: !!ok, migration, secrets, keys, google, rateLimit, shopEnabled };
}

if (require.main === module) main(process.argv.slice(2)).then(result => {
  console.log(JSON.stringify(result, null, 2));
  if (result.ok === false) process.exitCode = 1;
}).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { main };
