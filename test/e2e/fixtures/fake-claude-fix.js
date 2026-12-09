#!/usr/bin/env node
// A stand-in for Claude Code in the tests of the dictation correction: reads
// one stream-json user message from stdin and answers with a "corrected"
// phrase. Words in the phrase choose the failure to play.
//   STUDYNOTES_FAKE_FIX_LOG    one JSON line per start and per message
//   STUDYNOTES_FAKE_FIX_HOLD   while this file exists, answers wait
const fs = require('fs');

const args = process.argv.slice(2);
const log = (o) => { const f = process.env.STUDYNOTES_FAKE_FIX_LOG; if (f) fs.appendFileSync(f, JSON.stringify({ pid: process.pid, ...o }) + '\n'); };
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
const promptFile = args[args.indexOf('--system-prompt-file') + 1];
log({ start: true, args, cwd: process.cwd(), files: fs.readdirSync(process.cwd()), system: fs.existsSync(promptFile) ? fs.readFileSync(promptFile, 'utf8') : null });

let input = '';
let answered = false;
async function answer() {
  if (answered || !input.includes('\n')) return;
  answered = true;
  const message = JSON.parse(input.split('\n')[0]);
  const prompt = message.message.content.map((b) => b.text).join('');
  const phrase = (/<phrase>\n?([\s\S]*?)\n?<\/phrase>\s*$/.exec(prompt) || [])[1] || '';
  log({ prompt, phrase });
  const hold = process.env.STUDYNOTES_FAKE_FIX_HOLD;
  while (hold && fs.existsSync(hold)) await new Promise((r) => setTimeout(r, 50));
  out({ type: 'system', subtype: 'init', session_id: 'fix-1' });
  if (/slowphrase/.test(phrase)) await new Promise((r) => setTimeout(r, 30000));
  if (/failphrase/.test(phrase)) { process.stderr.write('boom\n'); process.exit(1); }
  if (/signedoutphrase/.test(phrase)) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Please run /login' }); return; }
  if (/toolphrase/.test(phrase)) out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } });
  let fixed = phrase.replace(/mose fet/g, 'MOSFET').replace(/pulse with/g, 'pulse width');
  fixed = fixed.charAt(0).toUpperCase() + fixed.slice(1) + '.';
  if (/translatephrase/.test(phrase)) fixed = 'Das ist eine ganz andere Sache.';
  out({ type: 'result', subtype: 'success', is_error: false, result: fixed });
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { input += c; answer(); });
process.stdin.on('end', () => { if (!answered && !input.includes('\n')) process.exit(0); });
