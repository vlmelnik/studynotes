#!/usr/bin/env node
'use strict';
const { readFileSync } = require('node:fs');
const { UPDATE_WORKER_URL } = require('../../src/main/app-update');

async function main(args) {
  const [command, ...rest] = args;
  const id = command === 'list' ? null : rest.shift();
  const validOptions = !rest.length || (rest.length === 2 && rest[0] === '--token-file');
  if (!['list', 'show', 'revoke', 'unrevoke', 'reset'].includes(command) ||
      (command !== 'list' && !/^[a-f0-9]{64}$/.test(id || '')) || !validOptions) {
    throw new Error('Usage: node tools/licence/admin.js list | show/revoke/unrevoke/reset <keyId> [--token-file <path>]');
  }
  const token = (rest.length ? readFileSync(rest[1], 'utf8') : process.env.ADMIN_TOKEN || '').trim();
  if (!token) throw new Error('Set ADMIN_TOKEN or pass --token-file <path>.');
  let route = '/v1/licence/admin';
  if (id) route += '/' + id;
  const read = command === 'list' || command === 'show';
  if (!read) route += '/' + command;
  const url = new URL(route, process.env.STUDYNOTES_LICENCE_ADMIN_URL || UPDATE_WORKER_URL);
  if (url.protocol !== 'https:') throw new Error('The licence admin endpoint requires HTTPS.');
  const response = await fetch(url, { method: read ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`Licence admin request failed (HTTP ${response.status}).`);
  console.log(JSON.stringify(await response.json(), null, 2));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
