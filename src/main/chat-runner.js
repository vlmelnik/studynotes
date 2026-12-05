'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { lineReader } = require('../shared/mcp-protocol');

function findBin(name, configured, extraPaths) {
  const names = process.platform === 'win32' ? [name + '.exe', name + '.cmd'] : [name];
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const tries = [configured, process.env[`STUDYNOTES_${name.toUpperCase()}_BIN`],
    ...dirs.flatMap((dir) => names.map((file) => path.join(dir, file))), ...extraPaths];
  return tries.filter(Boolean).find((file) => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  }) || null;
}

const isCmd = (bin) => process.platform === 'win32' && /\.cmd$/i.test(bin);

function binInfo(bin) {
  if (!bin) return { found: false };
  let version = '';
  try { version = execFileSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true, shell: isCmd(bin) }).trim(); } catch { /* still usable */ }
  return { found: true, path: bin, version };
}

// npm's .cmd shims need the Windows shell. Prompts are sent over stdin.
function launch(bin, args, opts) {
  if (!isCmd(bin)) return spawn(bin, args, opts);
  const command = `"${bin}" ${args.map((a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a)).join(' ')}`;
  return spawn('cmd.exe', ['/d', '/s', '/c', command], { ...opts, windowsVerbatimArguments: true });
}

function killTree(p) {
  if (!p.pid || p.exitCode != null || p.signalCode != null) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {});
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
    readEvents(p.stdout, (event) => onEvent(event, turn));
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

module.exports = { ChatRunner, binInfo, findBin, killTree };
