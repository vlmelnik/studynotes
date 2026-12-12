'use strict';
// Which models and reasoning efforts the installed CLIs accept: StudyNotes asks
// them, so no model names are written down here. No message is sent to a model.
//   Claude Code: its control protocol (as the Agent SDK uses it) – `initialize`
//                lists the models, `set_model` + `get_settings` say which effort
//                each one runs with.
//   Codex:       `codex app-server` – `model/list` and `config/read`.
//   Antigravity: `agy models`.

const fsp = require('fs').promises;
const { lineReader } = require('../shared/mcp-protocol');
const { claudeCatalog, codexCatalog, agyCatalog } = require('../shared/chat-models');
const { launch, killTree } = require('./chat-runner');
const { agyModels } = require('./agy-chat');

const WAIT = 20000;

/** A CLI kept open for a few questions: ask(id, message) → its answer; close() ends it. */
function talk(bin, args, { cwd, env, answer }) {
  const p = launch(bin, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const waiting = new Map();
  let gone = null;
  const fail = (err) => {
    gone = err;
    for (const w of waiting.values()) w.reject(err);
    waiting.clear();
  };
  p.on('error', fail);
  p.on('close', (code) => fail(new Error(`stopped (exit code ${code})`)));
  p.stdin.on('error', () => {});
  p.stderr.resume();
  const feed = lineReader();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (chunk) => {
    for (const line of feed(chunk)) {
      let a = null;
      try { a = answer(JSON.parse(line.trim())); } catch { /* a log line */ }
      const w = a && waiting.get(a.id);
      if (!w) continue;
      waiting.delete(a.id);
      // (refused: the CLI itself said no, unlike one that stopped or never answered)
      if (a.error) w.reject(Object.assign(new Error(a.error), { refused: true })); else w.resolve(a.result || {});
    }
  });
  const send = (message) => p.stdin.write(JSON.stringify(message) + '\n');
  return {
    send,
    ask(id, message) {
      return new Promise((resolve, reject) => {
        if (gone) { reject(gone); return; }
        const timer = setTimeout(() => { waiting.delete(id); reject(new Error('no answer')); }, WAIT);
        waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
        send(message);
      });
    },
    close() {
      p.stdin.end();
      if (gone) return;
      // it ends by itself once the input closes, its own housekeeping undisturbed; killed only if not
      const timer = setTimeout(() => killTree(p), 2000);
      p.on('close', () => clearTimeout(timer));
    },
  };
}

async function askClaude(bin, cwd) {
  await fsp.mkdir(cwd, { recursive: true });
  const cli = talk(bin, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'], {
    cwd,
    env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_AUTO_CONNECT_IDE: '0' },
    answer: (m) => (m.type === 'control_response' ? { id: m.response.request_id, result: m.response.response, error: m.response.subtype === 'success' ? null : m.response.error || 'refused' } : null),
  });
  let n = 0;
  const control = (request) => { const id = `sn${++n}`; return cli.ask(id, { type: 'control_request', request_id: id, request }); };
  try {
    const { models = [] } = await control({ subtype: 'initialize' });
    let applied = {};
    const efforts = {};
    const refused = new Set();
    let taken = false;
    // an older CLI does not say which effort applies: the picker then names none
    try {
      applied = (await control({ subtype: 'get_settings' })).applied || {};
      for (const m of models) {
        // (refused, for example a model the plan does not include: not offered)
        try { await control({ subtype: 'set_model', model: m.value }); } catch (err) {
          if (!err.refused) throw err;
          refused.add(m.value);
          continue;
        }
        taken = true;
        efforts[m.value] = ((await control({ subtype: 'get_settings' })).applied || {}).effort || '';
      }
    } catch { /* the list is still good */ }
    // (a CLI that takes no model at all this way does not know set_model: all stay)
    return claudeCatalog(taken ? models.filter((m) => !refused.has(m.value)) : models, applied, efforts);
  } finally { cli.close(); }
}

async function askCodex(bin, cwd, accountOnly = false) {
  await fsp.mkdir(cwd, { recursive: true });
  const cli = talk(bin, ['app-server'], { cwd, answer: (m) => (m.id != null && !m.method ? { id: m.id, result: m.result, error: m.error && (m.error.message || 'failed') } : null) });
  let n = 0;
  const rpc = (method, params) => cli.ask(++n, { id: n, method, params });
  try {
    await rpc('initialize', { clientInfo: { name: 'studynotes', title: 'StudyNotes', version: '1' } });
    cli.send({ method: 'initialized' });
    if (accountOnly) return await rpc('account/read', { refreshToken: false });
    const list = [];
    let cursor = null;
    do {
      const page = await rpc('model/list', cursor ? { cursor } : {});
      list.push(...(page.data || []));
      cursor = page.nextCursor;
    } while (cursor && list.length < 200);
    const config = (await rpc('config/read', {}).catch(() => ({}))).config || {};
    return codexCatalog(list, config);
  } finally { cli.close(); }
}

function askAgy(bin) {
  return new Promise((resolve, reject) => {
    const p = launch(bin, ['models'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const timer = setTimeout(() => { killTree(p); reject(new Error('no answer')); }, WAIT);
    let out = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (c) => { out += c; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', () => { clearTimeout(timer); resolve(agyCatalog(agyModels(out))); });
  });
}

module.exports = { askClaude, askCodex, askAgy };
