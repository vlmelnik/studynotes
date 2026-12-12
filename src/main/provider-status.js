'use strict';
// Status checks are asynchronous. Never forward a transcript, error message
// or a CLI's whole account object across IPC.
const { stripVTControlCharacters } = require('node:util');
const { launch, killTree } = require('./chat-runner');
const { askCodex } = require('./chat-models');

function parseStatus(engine, result, code) {
  const error = { state: 'error' }, signedOut = { state: 'signedOut' };
  const ready = (email, plan) => ({
    state: 'ready',
    account: typeof email === 'string' && /^[^\s<>@]+@[^\s<>@]+$/.test(email) ? email.slice(0, 254) : '',
    plan: typeof plan === 'string' && /^[\w .+-]{1,48}$/.test(plan) ? plan : '',
  });
  if (engine === 'claude') {
    let status;
    try { status = JSON.parse(result); } catch { return error; }
    if (status?.loggedIn === false) return signedOut;
    return code === 0 && status?.loggedIn === true ? ready(status.email, status.subscriptionType || status.planTier) : error;
  }
  if (engine === 'codex') {
    if (result?.account === null) return signedOut;
    const a = result?.account;
    return a && typeof a === 'object' ? ready(a.email, a.planType) : error;
  }
  if (engine === 'agy') {
    if (code === 1 && /not (?:signed|logged) in|sign in|agy login/i.test(result)) return signedOut;
    if (code === 0 && /signed in|logged in/i.test(result)) return ready(result.match(/\bas (\S+@\S+)/i)?.[1]);
  }
  return error;
}

function probe(bin, args) {
  return new Promise((resolve) => {
    const child = launch(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => { killTree(child); resolve({}); }, 15000);
    let out = '', err = '';
    child.stdout.setEncoding('utf8').on('data', (c) => { if (out.length < 16384) out += c; });
    child.stderr.setEncoding('utf8').on('data', (c) => { if (err.length < 16384) err += c; });
    const finish = (code) => {
      clearTimeout(timer);
      resolve({ code, text: stripVTControlCharacters(out.trim() || err.trim()) });
    };
    child.on('error', () => finish(null));
    child.on('close', finish);
  });
}

async function providerStatus(engine, bin, cwd) {
  if (!bin) return { found: false, state: 'missing' };
  const status = async () => {
    if (engine === 'codex') return parseStatus(engine, await askCodex(bin, cwd, true));
    const { text, code } = await probe(bin, engine === 'claude' ? ['auth', 'status', '--json'] : ['login', '--status']);
    return parseStatus(engine, text, code);
  };
  const [v, info] = await Promise.all([probe(bin, ['--version']).catch(() => ({})), status().catch(() => ({ state: 'error' }))]);
  const version = v.code === 0 && v.text.match(/\b(?:v)?(\d+\.\d+(?:\.\d+)?(?:-[\w.-]+)?)\b/i);
  return { found: true, path: bin, version: version ? version[1] : '', ...info };
}

module.exports = { providerStatus, parseStatus };
