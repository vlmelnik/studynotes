'use strict';
// The Claude process behind the dictation correction, with a fake CLI.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { DictationFixer } = require('../../../src/main/dictation-fix');

const FAKE = path.join(__dirname, '..', '..', 'e2e', 'fixtures', 'fake-claude-fix.js');

function setup(t, opts = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-fix-'));
  const logFile = path.join(tmp, 'log.jsonl');
  const children = [];
  const fixer = new DictationFixer({
    dir: path.join(tmp, 'dictation-fix'),
    launch: (bin, args, o) => {
      const p = spawn(process.execPath, [FAKE, ...args], { ...o, env: { ...o.env, STUDYNOTES_FAKE_FIX_LOG: logFile } });
      children.push(p);
      return p;
    },
    ...opts,
  });
  t.after(async () => {
    fixer.stop();
    for (const p of children) {
      if (p.exitCode == null && p.signalCode == null) await new Promise((r) => { p.once('close', r); p.kill(); });
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  });
  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l)) : []);
  return { fixer, log, children };
}

const request = (phrase) => ({ phrase, page: 'Pulse width modulation.', terms: ['MOSFET'] });
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); };

test('corrects a phrase with Claude without tools, MCP or user settings, in a folder of its own', { timeout: 30000 }, async (t) => {
  const { fixer, log } = setup(t);
  assert.strictEqual(await fixer.correct('claude', request('the mose fet switches')), 'The MOSFET switches.');
  const start = log().find((e) => e.start);
  const { args } = start;
  const opt = (name) => args[args.indexOf(name) + 1];
  assert.strictEqual(opt('--tools'), '');
  assert.ok(args.includes('--strict-mcp-config') && !args.includes('--mcp-config'));
  assert.ok(args.includes('--safe-mode') && args.includes('--no-session-persistence'));
  assert.ok(!args.includes('--allowedTools') && !args.includes('--dangerously-skip-permissions'));
  assert.strictEqual(opt('--model'), 'haiku');
  assert.strictEqual(path.basename(start.cwd), 'dictation-fix');
  assert.deepStrictEqual(start.files, ['system-prompt.md']);
  assert.ok(/never translate/i.test(start.system));
  const sent = log().find((e) => e.prompt);
  assert.ok(sent.prompt.includes('MOSFET') && sent.prompt.includes('Pulse width modulation.'));
});

test('a prepared process takes the next phrase; each process gets one message', { timeout: 30000 }, async (t) => {
  const { fixer, log, children } = setup(t);
  await fixer.prepare('claude');
  await until(() => log().some((e) => e.start));
  assert.strictEqual(children.length, 1);
  assert.strictEqual(await fixer.correct('claude', request('first words')), 'First words.');
  assert.strictEqual(log().find((e) => e.prompt).pid, children[0].pid);
  assert.strictEqual(children.length, 2, 'the next one is started at once');
  assert.strictEqual(await fixer.correct('claude', request('second words')), 'Second words.');
  const pids = log().filter((e) => e.prompt).map((e) => e.pid);
  assert.strictEqual(new Set(pids).size, 2);
});

test('after stop() nothing waits and nothing new is prepared', { timeout: 30000 }, async (t) => {
  const { fixer, children } = setup(t);
  await fixer.prepare('claude');
  const standby = children[0];
  fixer.stop();
  await until(() => standby.exitCode != null || standby.signalCode != null);
  assert.ok(standby.exitCode != null || standby.signalCode != null);
  assert.strictEqual(await fixer.correct('claude', request('late words')), 'Late words.');
  assert.strictEqual(children.length, 2, 'only the one that answered');
});

test('no answer: failure, not signed in, tool use, rejected reply, timeout, no CLI', { timeout: 60000 }, async (t) => {
  const { fixer, children } = setup(t, { timeout: 3000 });
  for (const phrase of ['failphrase', 'signedoutphrase', 'toolphrase', 'translatephrase']) {
    assert.strictEqual(await fixer.correct('claude', request(phrase)), null, phrase);
  }
  const t0 = Date.now();
  assert.strictEqual(await fixer.correct('claude', request('slowphrase')), null);
  assert.ok(Date.now() - t0 < 10000);
  const n = children.length;
  assert.strictEqual(await fixer.correct(null, request('words')), null);
  assert.strictEqual(children.length, n);
});

test('a CLI that cannot be started gives no answer', { timeout: 30000 }, async (t) => {
  const { fixer } = setup(t, { launch: (bin, args, o) => spawn(path.join(os.tmpdir(), 'sn-no-such-program'), args, o) });
  await fixer.prepare('claude');
  assert.strictEqual(await fixer.correct('claude', request('words')), null);
});

test('quit() also ends the process that is answering', { timeout: 30000 }, async (t) => {
  const { fixer, log } = setup(t, { timeout: 20000 });
  const answer = fixer.correct('claude', request('slowphrase'));
  await until(() => log().some((e) => e.prompt));
  const t0 = Date.now();
  fixer.quit();
  assert.strictEqual(await answer, null);
  assert.ok(Date.now() - t0 < 10000);
});
