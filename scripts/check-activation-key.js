'use strict';
const { createPublicKey } = require('node:crypto');
const { ACTIVATION_PUBLIC_KEY } = require('../src/main/licence');
const { isTestBuild } = require('../src/shared/licence');

function checkKey(version, pem = ACTIVATION_PUBLIC_KEY) {
  if (isTestBuild(version)) return;
  try {
    if (pem.startsWith('-----BEGIN PUBLIC KEY-----') && createPublicKey(pem).asymmetricKeyType === 'ed25519') return;
  } catch { /* Report the configuration fix without printing the supplied value. */ }
  throw new Error('Stable packaging requires a valid Ed25519 ACTIVATION_PUBLIC_KEY in src/main/licence.js.');
}

exports.beforePack = ({ packager }) => checkKey(packager.appInfo.version);
exports.checkKey = checkKey;
