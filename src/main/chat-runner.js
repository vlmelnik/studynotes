'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync, spawnSync } = require('child_process');
const { lineReader } = require('../shared/mcp-protocol');

function findBin(name, configured, extraPaths) {
  const names = process.platform === 'win32' ? [name + '.exe', name + '.cmd'] : [name];
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  // under test only a given program counts: a test never starts an installed CLI
  const installed = process.env.STUDYNOTES_TEST ? [] : [...dirs.flatMap((dir) => names.map((file) => path.join(dir, file))), ...extraPaths];
  const tries = [configured, process.env[`STUDYNOTES_${name.toUpperCase()}_BIN`], ...installed];
  return tries.filter(Boolean).find((file) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }) || null;
}

const isCmd = (bin) => process.platform === 'win32' && /\.cmd$/i.test(bin);

// npm's .cmd shims ("node cli.js %*") need cmd.exe, and cmd parses the line twice
// (once for us, once in the shim's %*). As cross-spawn does it: every argument is
// quoted for the C runtime (\" and doubled backslashes before quotes), then cmd's
// special characters get ^ – twice; the whole line is quoted once more for /s /c.
const META = /[()%!^"<>&|]/g;
function cmdArg(a) {
  let s = String(a).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  s = `"${s}"`;
  return s.replace(META, '^$&').replace(META, '^$&');
}
function cmdLine(bin, args) { return `""${bin}" ${args.map(cmdArg).join(' ')}"`; }

// Prompts are sent over stdin.
function launch(bin, args, opts) {
  if (!isCmd(bin)) return spawn(bin, args, opts);
  // The shim path can come from settings. Expand it once inside fixed quotes,
  // with delayed expansion off. Never interpolate a path into the shell command.
  if (/["\r\n]/.test(bin)) throw new Error('Invalid program path');
  return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', cmdLine('%SN_CLI_SHIM%', args)],
    { ...opts, env: { ...(opts.env || process.env), SN_CLI_SHIM: bin }, windowsVerbatimArguments: true });
}

/** Runs a CLI and returns its output (also npm .cmd shims). */
function runSync(bin, args, timeout = 15000) {
  const opts = { encoding: 'utf8', timeout, windowsHide: true };
  if (!isCmd(bin)) return execFileSync(bin, args, opts);
  return execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine(bin, args)], { ...opts, windowsVerbatimArguments: true });
}

function binInfo(bin) {
  if (!bin) return { found: false };
  let version = '';
  try { version = runSync(bin, ['--version']).trim(); } catch { /* still usable */ }
  return { found: true, path: bin, version };
}

// sync: the app is quitting – it would be gone before taskkill has walked the tree
function killTree(p, { sync = false } = {}) {
  if (!p.pid || p.exitCode != null || p.signalCode != null) return;
  try {
    if (process.platform === 'win32') {
      const args = ['/pid', String(p.pid), '/T', '/F'];
      if (sync) spawnSync('taskkill', args, { windowsHide: true, timeout: 5000 });
      else spawn('taskkill', args, { windowsHide: true }).on('error', () => {});
    } else p.kill();
  } catch { /* gone */ }
}

function readEvents(stdout, onEvent) {
  const feed = lineReader();
  stdout.setEncoding('utf8');
  stdout.on('data', (chunk) => {
    for (const line of feed(chunk)) {
      let event;
      try { event = JSON.parse(line.trim()); } catch { continue; }
      onEvent(event);
    }
  });
}

class ChatRunner {
  constructor() { this.runs = new Map(); }

  run({ id, name, bin, args, cwd, sessionId = null, stdin, onEvent, emit, onFinish, launcher,
    formatError = (text) => text.split('\n').slice(-3).join('\n') }) {
    const opts = { cwd, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true };
    const p = launcher ? launcher(args, { bin, ...opts }) : launch(bin, args, opts);
    this.runs.set(id, p);
    let stderr = '';
    const turn = {
      process: p,
      sessionId,
      finished: false,
      finish: (result) => {
        if (turn.finished) return;
        turn.finished = true;
        if (this.runs.get(id) === p) this.runs.delete(id);
        onFinish?.(p);
        emit({ kind: 'done', sessionId: turn.sessionId, ...result });
      },
    };
    p.on('error', (e) => turn.finish({ error: name + ' could not be started: ' + e.message }));
    p.on('close', (code) => {
      if (!code) return turn.finish({});
      turn.finish({ error: formatError(stderr.trim()) || `${name} stopped (exit code ${code}).` });
    });
    p.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
    // (a line after the end – the same chunk, or before the process exits – is not shown)
    readEvents(p.stdout, (event) => { if (!turn.finished) onEvent(event, turn); });
    p.stdin.on('error', () => {});
    if (stdin !== undefined) p.stdin.end(stdin);
    return turn;
  }

  stop(id) {
    const p = this.runs.get(id);
    if (!p) return;
    this.runs.delete(id);
    killTree(p);
  }
}

module.exports = { ChatRunner, binInfo, findBin, killTree, launch, runSync, cmdLine };
