'use strict';
// Beta. The CLI owns the browser callback, credential storage and sign-out.
// No interactive stdin, terminal transcript, or renderer-supplied link.
const { stripVTControlCharacters } = require('node:util');
const { launch, killTree } = require('./chat-runner');

const commands = {
  claude: { login: ['auth', 'login', '--claudeai'], logout: ['auth', 'logout'] },
  codex: { login: ['login', '--device-auth'], logout: ['logout'] },
  agy: { login: ['login'], logout: ['logout'] },
};

function signInUrl(engine, text) {
  if (text.length > 8192 || /[\s\\]/.test(text)) return null;
  let url;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null;
  for (const [key, value] of url.searchParams) {
    // Claude uses code=true to request an authorization code. A returned code is private.
    if (engine === 'claude' && key === 'code' && value === 'true') continue;
    if (/token|password|secret|^code$/i.test(key)) return null;
  }
  const { hostname, pathname } = url;
  if (engine === 'claude' && ['claude.ai', 'console.anthropic.com', 'platform.claude.com'].includes(hostname)
    && pathname === '/oauth/authorize') return url;
  if (engine === 'claude' && hostname === 'claude.com' && pathname === '/cai/oauth/authorize') return url;
  if (engine === 'codex' && hostname === 'auth.openai.com' && pathname === '/codex/device') return url;
  if (engine === 'agy' && hostname === 'accounts.google.com' && /^\/o\/oauth2\/(v2\/)?auth$/.test(pathname)) return url;
  return null;
}

function readLogin(stream, engine, flow) {
  let partial = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    if (flow.state !== 'running') return;
    const lines = (partial + chunk).split(/[\r\n]/);
    partial = lines.pop().slice(-8192);
    for (const raw of lines) {
      const line = stripVTControlCharacters(raw).trim();
      const link = line.match(/(?:^|\s)(https:\/\/\S+)$/);
      if (link) flow.url ||= signInUrl(engine, link[1]);
      if (engine === 'codex' && /^[A-Z0-9]{4,5}-[A-Z0-9]{4,5}$/.test(line)) flow.code = line;
    }
  });
}

class ProviderAuth {
  constructor({ spawn = launch, kill = killTree, openExternal, timeout = 300000, drain = 1000 }) {
    this.flows = new Map();
    Object.assign(this, { spawn, kill, openExternal, timeout, drain });
  }

  start(engine, action, bin) {
    if (!Object.hasOwn(commands, engine) || !['login', 'logout'].includes(action)) throw new Error('Invalid sign-in request');
    if (this.flows.get(engine)?.state === 'running') throw new Error('Already running');
    const flow = { state: bin ? 'running' : 'missing' };
    this.flows.set(engine, flow);
    if (!bin) return;
    let timer, child;
    const finish = (state, quitting) => {
      if (flow.state !== 'running') return;
      clearTimeout(timer);
      this.flows.set(engine, { state });
      flow.state = state;
      flow.url = flow.code = null;
      if (state === 'cancelled' || state === 'timeout') this.kill(child, { sync: quitting === true });
    };
    flow.cancel = (quitting) => finish('cancelled', quitting);
    const fail = (err) => finish(err.code === 'ENOENT' ? 'missing' : 'error');
    try {
      child = this.spawn(bin, commands[engine][action], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) { fail(err); return; }
    child.on('error', fail);
    const ended = (code) => finish(code === 0 ? 'done' : 'error');
    child.once('close', ended);
    // (a helper the CLI leaves behind can hold its output open: then 'close' never comes)
    child.once('exit', (code) => setTimeout(ended, this.drain, code));
    timer = setTimeout(() => finish('timeout'), this.timeout);
    for (const stream of [child.stdout, child.stderr]) {
      if (action === 'login') readLogin(stream, engine, flow);
      else stream.resume();
    }
  }

  read(engine) {
    const { state = 'idle', url, code } = this.flows.get(engine) || {};
    return { state, ...(url && { host: url.hostname }), ...(code && { code }) };
  }

  async open(engine) {
    const url = this.flows.get(engine)?.url;
    if (!url) return false;
    try { await this.openExternal(url.href); return true; } catch { return false; }
  }

  cancel(engine) { this.flows.get(engine)?.cancel?.(); }
  /** The app quits: ends every pending CLI before returning. */
  close() { for (const flow of this.flows.values()) flow.cancel?.(true); }
}

module.exports = { ProviderAuth, signInUrl };
