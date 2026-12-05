'use strict';
// The same chat with Google Gemini: StudyNotes starts the user's own
// Antigravity CLI (`agy acp`, signed in with their Google account) and talks
// the Agent Client Protocol (JSON-RPC over stdio) with it. Same interface as
// ClaudeCodeChat (src/main/claude-code.js): send(id, req, emit), stop(id), info().
//
// The StudyNotes MCP server is given per session (nothing is added to the
// user's agy settings). Tools that agy asks permission for come here: only the
// StudyNotes tools are allowed, anything else (commands, writing files,
// browser) is refused. agy runs some tools without asking (read_file,
// search_web – checked with agy 1.5.24); that cannot be switched off over ACP,
// so Settings says so (the user's decision, 2026-12-04).

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { INSTRUCTIONS, TOOLS } = require('../shared/mcp-tools');

const MCP_NAME = 'studynotes';
const OUR_TOOL = /^mcp_studynotes_/;
// exactly the StudyNotes tools, by name only (a title is free text and could pretend)
const OURS = new Set(TOOLS.map((t) => 'mcp_studynotes_' + t.name));

function findAgy(configured) {
  const tries = [];
  if (configured) tries.push(configured);
  if (process.env.STUDYNOTES_AGY_BIN) tries.push(process.env.STUDYNOTES_AGY_BIN);
  const names = process.platform === 'win32' ? ['agy.exe', 'agy.cmd'] : ['agy'];
  for (const dir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) for (const n of names) tries.push(path.join(dir, n));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) tries.push(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
  tries.push(path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'));
  return tries.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

/** `agy models` output → the Gemini models [{ id, name }] (other providers' models left out). */
function agyModels(out) {
  return String(out || '').split(/\r?\n/).map((l) => l.split('\t')).filter(([id, name]) => /^gemini-[\w.-]+$/.test(id || '') && name).map(([id, name]) => ({ id, name: name.trim() }));
}

/** The StudyNotes MCP server in ACP form (env as a list). */
function acpMcp(bridge) {
  return [{ name: MCP_NAME, command: bridge.command, args: bridge.args || [], env: Object.entries(bridge.env || {}).map(([name, value]) => ({ name, value: String(value) })) }];
}

/** One ACP session update → what the chat shows (pure, for tests). */
function acpUpdate(u) {
  if (!u || typeof u !== 'object') return null;
  if (u.sessionUpdate === 'agent_message_chunk' && u.content && u.content.type === 'text') return { kind: 'chunk', text: String(u.content.text || '') };
  if (u.sessionUpdate === 'tool_call') return { kind: 'tool', name: String(u.name || u.title || '').replace(OUR_TOOL, ''), input: u.rawInput || {} };
  return null;
}

/** The answer to a permission request: the StudyNotes tools once, everything else refused. */
function permission(params) {
  const name = String((params && params.toolCall && params.toolCall.name) || '');
  const options = (params && params.options) || [];
  const pick = OURS.has(name) ? options.find((o) => o.kind === 'allow_once') : options.find((o) => /^reject/.test(o.kind));
  return { outcome: pick ? { outcome: 'selected', optionId: pick.optionId } : { outcome: 'cancelled' } };
}

// .cmd files (npm installs) need the Windows shell; the arguments here never come from the user
function launch(bin, args, opts) {
  if (process.platform === 'win32' && /\.cmd$/i.test(bin)) return spawn('cmd.exe', ['/d', '/s', '/c', `"${bin}" ${args.join(' ')}`], { ...opts, windowsVerbatimArguments: true });
  return spawn(bin, args, opts);
}

// agy and the MCP bridge it started: the whole tree goes
function killTree(p) {
  if (!p || p.exitCode != null) return;
  if (process.platform === 'win32') { try { spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }); } catch { /* gone */ } } else { try { p.kill(); } catch { /* gone */ } }
}

class AgyChat {
  /** dir: a folder of its own; bridge: () => the MCP server entry { command, args, env }; launcher: tests */
  constructor({ dir, bridge, launcher }) {
    this.dir = dir; this.bridge = bridge; this.runs = new Map(); this.fake = !!launcher;
    this.launch = launcher || ((args, opts) => launch(opts.bin, args, opts));
  }

  info(configured) {
    const bin = findAgy(configured);
    if (!bin) return { found: false };
    let version = '';
    try { version = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true }).trim(); } catch { /* still usable */ }
    // the Gemini models of the user's plan (`agy models`: "<id>\t<name>" per line), for the model chooser
    let models = [];
    try { models = agyModels(execFileSync(bin, ['models'], { encoding: 'utf8', timeout: 20000, windowsHide: true })); } catch { /* typed by hand then */ }
    return { found: true, path: bin, version, models };
  }

  async send(id, { prompt, sessionId, model, bin: configured, attachments }, emit) {
    const bin = this.fake ? configured : findAgy(configured);
    if (!bin) { emit({ kind: 'done', error: 'Antigravity was not found. Install the Antigravity CLI (agy), run "agy" once in a terminal and sign in with your Google account, or set its path in Settings → AI assistant.' }); return; }
    await fsp.mkdir(this.dir, { recursive: true });
    const p = this.launch(['acp'], { bin, cwd: this.dir, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.runs.set(id, p);
    let buf = '', err = '', text = '', finished = false, session = null, n = 0;
    const waiting = new Map();
    const flush = () => { if (text.trim()) emit({ kind: 'text', text: text.trim() }); text = ''; };
    const finish = (e) => {
      if (finished) return;
      finished = true; flush(); this.runs.delete(id);
      for (const [, w] of waiting) w.reject(new Error('stopped'));
      try { p.stdin.end(); } catch { /* gone */ }
      killTree(p);
      emit({ kind: 'done', sessionId: session, ...e });
    };
    const write = (m) => { try { p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n'); } catch { /* gone */ } };
    // set-up calls have a time limit (a stalled sign-in must not hang the chat); the turn itself has none – Stop ends it
    const call = (method, params, ms = 60000) => new Promise((resolve, reject) => {
      const i = ++n;
      const t = ms ? setTimeout(() => { waiting.delete(i); reject(new Error(`Antigravity did not answer (${method}) – is it signed in? Run "agy" once in a terminal.`)); }, ms) : null;
      waiting.set(i, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      write({ id: i, method, params });
    });
    let live = false; // (a loaded session replays its history first: not shown again)
    p.on('error', (e) => finish({ error: 'Antigravity could not be started: ' + e.message }));
    p.stderr.on('data', (c) => { err = (err + c).slice(-2000); });
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (c) => {
      buf += c;
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id != null && !m.method && waiting.has(m.id)) {
          const w = waiting.get(m.id); waiting.delete(m.id);
          if (m.error) w.reject(new Error(m.error.message || 'Antigravity failed')); else w.resolve(m.result || {});
        } else if (m.method === 'session/request_permission') {
          const answer = permission(m.params);
          write({ id: m.id, result: answer });
          // refused (Gemini then ends its turn): say why instead of stopping silently
          const tc = (m.params && m.params.toolCall) || {};
          if (!OUR_TOOL.test(String(tc.name || tc.title || ''))) { flush(); emit({ kind: 'text', text: `⚠ Gemini wanted to use "${tc.title || tc.name || 'a tool'}" – here it may only use the StudyNotes tools. Ask again, or rephrase.` }); }
        } else if (m.method === 'session/update' && live) {
          const ev = acpUpdate(m.params && m.params.update);
          if (!ev) continue;
          if (ev.kind === 'chunk') text += ev.text;
          else if (ev.kind !== 'tool' || OUR_TOOL.test(String(m.params.update.name || ''))) { flush(); emit(ev); }
        } else if (m.id != null && m.method) write({ id: m.id, error: { code: -32601, message: 'not supported' } }); // (no files or terminal for the agent)
      }
    });
    p.on('close', (code) => finish(code ? { error: (err.trim().split('\n').slice(-3).join('\n')) || `Antigravity stopped (exit code ${code}).` } : {}));
    p.stdin.on('error', () => {});
    try {
      await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const mcpServers = acpMcp(this.bridge());
      if (sessionId && /^[\w-]+$/.test(sessionId)) {
        try { await call('session/load', { sessionId, cwd: this.dir, mcpServers }); session = sessionId; } catch (e) { if (finished) throw e; /* gone: a new one */ }
      }
      if (!session) {
        session = (await call('session/new', { cwd: this.dir, mcpServers })).sessionId;
        emit({ kind: 'session', sessionId: session });
      }
      if (model && /^[\w.-]+$/.test(model)) await call('session/set_model', { sessionId: session, modelId: model }).catch(() => {});
      // (the instructions go with the first message of a conversation)
      const intro = sessionId === session ? '' : `You are working inside StudyNotes, the user's note-taking app. ${INSTRUCTIONS}\nUse only the StudyNotes tools (MCP server "studynotes"); other tools are refused.\n\n`;
      const blocks = [{ type: 'text', text: intro + prompt }];
      for (const a of Array.isArray(attachments) ? attachments : []) {
        if (a && typeof a.data === 'string' && /^image\/(png|jpeg|gif|webp)$/.test(a.mime)) blocks.push({ type: 'image', mimeType: a.mime, data: a.data });
      }
      live = true;
      const r = await call('session/prompt', { sessionId: session, prompt: blocks }, 0);
      finish(r.stopReason === 'refusal' ? { error: 'Gemini refused to answer.' } : {});
    } catch (e) { finish(e.message === 'stopped' ? {} : { error: e.message }); }
  }

  stop(id) {
    const p = this.runs.get(id);
    if (!p) return;
    this.runs.delete(id);
    killTree(p);
  }
}

module.exports = { AgyChat, acpUpdate, permission, acpMcp, findAgy, agyModels };
