'use strict';
// The correction of a dictated phrase by the user's own Claude Code (Haiku).
// The page text in the prompt is untrusted, so the call has no tools, no MCP
// server and none of the user's settings, hooks or memory (--safe-mode), in a
// folder of its own. A process answers one phrase and ends, so no phrase sees
// another's text; while dictating, the next one is already started and waits
// for its message (about a second faster than starting it then).

const fs = require('fs');
const path = require('path');
const { launch: launchCli, killTree } = require('./chat-runner');
const { lineReader } = require('../shared/mcp-protocol');
const { SYSTEM_PROMPT, buildPrompt, acceptCorrection } = require('../shared/dictation-fix');

const TIMEOUT = 8000; // ms; a later answer is not worth waiting for
const IDLE = 120000; // ms a prepared process waits before it is ended

const fixArgs = (promptFile) => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--model', 'haiku', '--safe-mode', '--tools', '', '--strict-mcp-config', '--system-prompt-file', promptFile, '--no-session-persistence'];

class DictationFixer {
  /** dir: a folder of its own; launch(bin, args, options): how the CLI is started */
  constructor({ dir, launch = launchCli, timeout = TIMEOUT, idle = IDLE }) {
    Object.assign(this, { dir, launch, timeout, idle });
    this.standby = null;
    this.busy = new Set(); // processes answering a phrase
    this.active = false; // dictating: keep a process ready
    this.timer = null;
  }

  // a started CLI: { bin, p, over, reply: Promise of its text or null }
  start(bin) {
    const worker = { bin, p: null, over: false, reply: null };
    worker.reply = new Promise((resolve) => {
      const done = (text) => { worker.over = true; resolve(text); };
      try {
        fs.mkdirSync(this.dir, { recursive: true });
        const promptFile = path.join(this.dir, 'system-prompt.md');
        fs.writeFileSync(promptFile, SYSTEM_PROMPT);
        const p = worker.p = this.launch(bin, fixArgs(promptFile), {
          cwd: this.dir, env: { ...process.env, MAX_THINKING_TOKENS: '0' }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        });
        p.on('error', () => done(null));
        p.on('close', () => done(null));
        p.stdin.on('error', () => {});
        p.stderr.resume();
        const feed = lineReader();
        let usedTool = false;
        p.stdout.setEncoding('utf8');
        p.stdout.on('data', (chunk) => {
          for (const line of feed(chunk)) {
            let ev;
            try { ev = JSON.parse(line.trim()); } catch { continue; }
            if (ev.type === 'assistant' && ev.message?.content?.some?.((c) => c.type === 'tool_use')) usedTool = true;
            if (ev.type !== 'result') continue;
            const ok = !usedTool && !ev.is_error && (!ev.subtype || ev.subtype === 'success');
            done(ok && typeof ev.result === 'string' ? ev.result : null);
          }
        });
      } catch {
        done(null);
      }
    });
    return worker;
  }

  /** Start a process for the next phrase. */
  prepare(bin) {
    if (!bin) return;
    this.active = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.drop(), this.idle);
    this.timer.unref?.();
    if (this.standby && this.standby.bin === bin && !this.standby.over) return;
    this.drop();
    this.standby = this.start(bin);
  }

  /** { phrase, page, terms } → the corrected phrase, or null: keep it as it is. */
  async correct(bin, request) {
    if (!bin) return null;
    const ready = this.standby && this.standby.bin === bin && !this.standby.over;
    const worker = ready ? this.standby : this.start(bin);
    if (ready) this.standby = null;
    if (this.active) this.prepare(bin);
    const message = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: buildPrompt(request) }] } };
    try { worker.p?.stdin.end(JSON.stringify(message) + '\n'); } catch { /* ended meanwhile */ }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), this.timeout); });
    this.busy.add(worker);
    const reply = await Promise.race([worker.reply, late]);
    this.busy.delete(worker);
    clearTimeout(timer);
    if (reply === null && worker.p) killTree(worker.p);
    return reply === null ? null : acceptCorrection(request.phrase, reply, request.terms);
  }

  drop() {
    const worker = this.standby;
    this.standby = null;
    if (worker?.p) killTree(worker.p);
  }

  /** Dictation ended. */
  stop() {
    this.active = false;
    clearTimeout(this.timer);
    this.drop();
  }

  /** The app quits: nothing is left running, an answer on the way included. */
  quit() {
    this.stop();
    for (const worker of this.busy) if (worker.p) killTree(worker.p);
  }
}

module.exports = { DictationFixer, fixArgs };
