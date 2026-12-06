#!/usr/bin/env node
'use strict';
const { generateKeyPairSync } = require('node:crypto');
const { mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [dir, ...extra] = process.argv.slice(2);
if (!dir || extra.length) {
  console.error('Usage: node tools/licence/make-activation-keypair.js <new-directory>');
  process.exitCode = 1;
} else {
  try {
    // Require a new directory so an existing key pair is never overwritten.
    mkdirSync(dir, { mode: 0o700 });
    const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    writeFileSync(path.join(dir, 'server-private.pem'), privateKey, { flag: 'wx', mode: 0o600 });
    writeFileSync(path.join(dir, 'server-public.pem'), publicKey, { flag: 'wx' });
    console.log('Created server-private.pem and server-public.pem.');
  } catch (error) {
    console.error(`Could not create activation key pair (${error.code || 'error'}).`);
    process.exitCode = 1;
  }
}
