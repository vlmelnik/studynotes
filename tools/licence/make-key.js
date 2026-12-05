#!/usr/bin/env node
'use strict';
// Makes StudyNotes Pro keys – for the maintainer only. The private key stays on
// his PC (a git-ignored folder, e.g. dev-notes/licence/); never commit it, never
// paste it anywhere.
//
//   node tools/licence/make-key.js init <dir>
//       makes <dir>/private.pem and <dir>/public.pem (once); put public.pem into
//       src/main/licence.js (PUBLIC_KEY)
//   node tools/licence/make-key.js key <dir>/private.pem --name "Anna" [--expires 2027-06-30] [--id beta-01]
//       prints a key "SNPRO-…" to give to that person
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function makeKey(privatePem, { name = '', expires, id, features = ['pro'], issued = new Date().toISOString().slice(0, 10) } = {}) {
  const payload = { v: 1, id: id || crypto.randomBytes(6).toString('hex'), name, features, issued, ...(expires ? { expires } : {}) };
  const data = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  const sig = crypto.sign(null, Buffer.from(data), crypto.createPrivateKey(privatePem));
  return 'SNPRO-' + data + '.' + b64url(sig);
}

function main(argv) {
  const [cmd, target, ...rest] = argv;
  const opt = (name) => { const i = rest.indexOf('--' + name); return i >= 0 ? rest[i + 1] : undefined; };
  if (cmd === 'init' && target) {
    const priv = path.join(target, 'private.pem');
    if (fs.existsSync(priv)) { console.error(`${priv} exists – not overwritten (keys made with it would stop working).`); return 1; }
    fs.mkdirSync(target, { recursive: true });
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    fs.writeFileSync(path.join(target, 'public.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    console.log(`Made ${priv} (keep it secret) and public.pem:\n`);
    console.log(fs.readFileSync(path.join(target, 'public.pem'), 'utf8'));
    return 0;
  }
  if (cmd === 'key' && target) {
    const expires = opt('expires');
    if (expires && !/^\d{4}-\d{2}-\d{2}$/.test(expires)) { console.error('--expires YYYY-MM-DD'); return 1; }
    console.log(makeKey(fs.readFileSync(target, 'utf8'), { name: opt('name') || '', expires, id: opt('id') }));
    return 0;
  }
  console.error('usage: make-key.js init <dir> | key <private.pem> --name "…" [--expires YYYY-MM-DD] [--id …]');
  return 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { makeKey };
