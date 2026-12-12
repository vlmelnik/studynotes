'use strict';
const crypto = require('node:crypto');

// Same wire format for offline and shop issuance. Callers supply separate keys.
function makeKey(privatePem, { name = '', expires, id, features = ['pro'], issued = new Date().toISOString().slice(0, 10) } = {}) {
  const payload = { v: 1, id: id || crypto.randomBytes(16).toString('hex'), name, features, issued, ...(expires ? { expires } : {}) };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(data), crypto.createPrivateKey(privatePem));
  return 'SNPRO-' + data + '.' + sig.toString('base64url');
}

module.exports = { makeKey };
