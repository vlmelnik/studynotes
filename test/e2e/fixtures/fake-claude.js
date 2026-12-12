#!/usr/bin/env node
// A stand-in for Claude Code in tests (STUDYNOTES_CLAUDE_BIN): reads the prompt
// from stdin, talks to the StudyNotes MCP server named in --mcp-config exactly
// like Claude Code would, and prints stream-json events.
const fs = require('fs');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
if (args[0] === '--version') { console.log('2.5.0 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth') {
  if (args[1] === 'status') out({ loggedIn: true, subscriptionType: 'Pro', email: 'demo@example.invalid' });
  process.exit(args[1] === 'status' ? 0 : 1);
}
let prompt = '';
process.stdin.setEncoding('utf8');

// the model list is asked over the control protocol (src/main/chat-models.js): no prompt then
if (opt('--input-format') === 'stream-json') answerControl();
function answerControl() {
  const efforts = ['low', 'medium', 'high', 'max'];
  const m = (value, resolvedModel, displayName, extra) => ({ value, resolvedModel, displayName, supportsEffort: true, supportedEffortLevels: efforts, ...extra });
  const models = [m('default', 'claude-opus-t', 'Default (recommended)'), m('opus', 'claude-opus-t', 'Opus T'), m('sonnet', 'claude-sonnet-t', 'Sonnet T'),
    m('haiku', 'claude-haiku-t', 'Haiku T', { supportsEffort: false, supportedEffortLevels: undefined }), m('claude-paid-t', 'claude-paid-t', 'Paid T', { overflow: true }), m('claude-opus-t0', 'claude-opus-t0', 'Opus T0', { overflow: true })];
  // a plain run uses Sonnet T with high effort (as if set in the user's settings)
  let current = 'claude-sonnet-t', buf = '';
  // its own housekeeping after the input closed
  process.stdin.on('end', () => setTimeout(() => { if (process.env.FAKE_CLAUDE_BYE) fs.writeFileSync(process.env.FAKE_CLAUDE_BYE, 'bye'); }, 800));
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      let msg;
      try { msg = JSON.parse(buf.slice(0, i)); } catch { msg = {}; }
      buf = buf.slice(i + 1);
      if (msg.type !== 'control_request') continue;
      const req = msg.request;
      // a CLI that dies halfway through the questions
      if (process.env.FAKE_CLAUDE_DIE && req.model === 'haiku') process.exit(1);
      // like a model the plan does not include
      if (req.subtype === 'set_model' && req.model === 'claude-paid-t') {
        out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Usage credits are required for this model' } });
        continue;
      }
      if (req.subtype === 'set_model') current = (models.find((x) => x.value === req.model) || {}).resolvedModel || req.model;
      const response = req.subtype === 'initialize' ? { models }
        : req.subtype === 'get_settings' ? { applied: { model: current, effort: current === 'claude-sonnet-t' ? 'high' : 'medium' } } : {};
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
    }
  });
}
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', async () => {
  if (/"control_request"/.test(prompt.slice(0, 200))) return;
  // with attachments StudyNotes sends one stream-json user message (text, images, documents)
  let content = [];
  if (opt('--input-format') === 'stream-json') {
    content = JSON.parse(prompt.trim().split('\n')[0]).message.content;
    prompt = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  }
  const session = opt('--resume') || 'sess-1';
  out({ type: 'system', subtype: 'init', session_id: session, model: opt('--model') || 'default' });
  if (/not signed in test/.test(prompt)) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', session_id: session }); return; }
  if (/slow stop test/.test(prompt)) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'working slowly...' }] } });
    await new Promise((r) => setTimeout(r, 15000));
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: session, total_cost_usd: 0 });
    return;
  }
  const cfg = JSON.parse(fs.readFileSync(opt('--mcp-config'), 'utf8')).mcpServers.studynotes;
  const srv = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = new Map();
  srv.stdout.setEncoding('utf8');
  srv.stdout.on('data', (c) => { buf += c; for (let i; (i = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } });
  let n = 0;
  const rpc = (method, params) => new Promise((r) => { const id = ++n; waiting.set(id, r); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  const text = (r) => (r.result ? r.result.content.map((c) => c.text).join('\n') : r.error.message);
  const flags = `flags: strict=${args.includes('--strict-mcp-config')} blocked=${(opt('--disallowedTools') || '').includes('Bash')} allowed=${(opt('--allowedTools') || '').split(',').length} prompt-file=${fs.existsSync(opt('--append-system-prompt-file') || '')}`;
  const tool = async (name, args) => {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__studynotes__' + name, input: args }] } });
    return text(await rpc('tools/call', { name, arguments: args }));
  };
  if (/Study session "/.test(prompt)) {
    const lines = (prompt.split('Material (')[1] || '').split('\n').filter((l) => /^\[/.test(l));
    const picLine = lines.find((l) => /^\[(a\d+)\] \((?:region|page|window)/.test(l) && !/\(text source\)/.test(l))
      || lines.find((l) => /^\[(a\d+)\] \((?:region|page|window)/.test(l));
    const ref = picLine ? (/^\[(a\d+)\]/.exec(picLine) || [])[1] : null;
    const textMarks = lines.filter((l) => /\(text source\)/.test(l)).length;
    const picMarks = lines.filter((l) => /\(picture\)/.test(l)).length;
    const explicit = /never insert it as an image/.test(prompt);
    const path = (/path: ([^)]+)\)/.exec(prompt) || [])[1];
    const page = Number((/at page (\d+)/.exec(prompt) || [])[1]);
    // STUDYNOTES_FAKE_STUDY_NOTES: a JSON file with the blocks to write; image blocks get the attached picture
    const scripted = process.env.STUDYNOTES_FAKE_STUDY_NOTES && JSON.parse(fs.readFileSync(process.env.STUDYNOTES_FAKE_STUDY_NOTES, 'utf8'));
    const blocks = scripted ? scripted.map((b) => (b.type === 'image' ? { ...b, ref } : b)) : [{ type: 'heading', level: 1, text: 'Study notes' }];
    if (ref && !scripted) blocks.push({ type: 'image', ref, caption: 'from the session' });
    const r = text(await rpc('tools/call', { name: 'write_notes', arguments: { notebook: path, page, place: 'next_page', blocks } }));
    if (scripted) out({ type: 'assistant', message: { content: [{ type: 'text', text: r }] } });
    else out({ type: 'assistant', message: { content: [{ type: 'text', text: `study: images=${content.filter((b) => b.type === 'image').length} lines=${lines.length} wishes=${/The user's wishes: focus on formulas/.test(prompt)} textMarks=${textMarks} picMarks=${picMarks} explicit=${explicit} ${r}` }] } });
  } else if (/flags test/.test(prompt)) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `claude: model=${opt('--model') || 'none'} effort=${opt('--effort') || 'none'}` }] } });
  } else if (/transcript test/.test(prompt)) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'got: ' + [/Transcript of the recording [^\n]+/, /fake transcript: [^\n]+/].map((re) => (re.exec(prompt) || ['nothing'])[0]).join(' ') }] } });
  } else if (/picture test/.test(prompt)) {
    const seen = `seen: images=${content.filter((b) => b.type === 'image').length} documents=${content.filter((b) => b.type === 'document').length} text-file=${/--- notes\.txt ---\nhello from a file/.test(prompt)}`;
    const ref = (/(a\d+) = "[^"]+" \(picture\)/.exec(prompt) || [])[1];
    const path = (/path: ([^)]+)\)/.exec(prompt) || [])[1];
    const page = Number((/at page (\d+)/.exec(prompt) || [])[1]);
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__studynotes__write_notes', input: {} }] } });
    const r = text(await rpc('tools/call', { name: 'write_notes', arguments: { notebook: path, page, place: 'below', blocks: [{ type: 'heading', level: 2, text: 'Picture' }, { type: 'image', ref, caption: 'From the chat' }] } }));
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `**${seen}**\n- ref ${ref}\n- ${r}` }] } });
  } else if (/Fill the worksheet/.test(prompt)) {
    const notebook = (/path: ([^)]+)\)/.exec(prompt) || [])[1];
    const page = Number((/at page (\d+)/.exec(prompt) || [])[1]);
    const list = await tool('list_notebooks', {});
    const read = await tool('read_notebook', { notebook, from: page, to: page });
    const areas = read.split('\n').filter((s) => s.startsWith('- {"id":')).map((s) => JSON.parse(s.slice(2)));
    const boxes = areas.filter((a) => a.kind === 'box' && !a.filled);
    const added = await tool('add_text', { notebook, page, text: 'This must not appear on the PDF.' });
    const filled = await tool('fill_answers', { notebook, page, answers: boxes.map((a, i) => ({
      area: a.id,
      blocks: i === 0 ? [{ type: 'heading', text: 'Result' }, { type: 'paragraph', text: 'The **value** is $x$.' }]
        : i === 1 ? [{ type: 'formula', latex: 'x=2' }] : [{ type: 'paragraph', text: 'Too long to fit. '.repeat(200) }],
      ...(i === 1 ? { color: '#334455' } : {}),
    })) });
    const reread = await tool('read_notebook', { notebook, from: page, to: page });
    const count = (reread.match(/"filled":true/g) || []).length;
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `${list}\n${read}\n${added}\n${filled}\nfilled after: ${count}\n${flags}` }] } });
  } else if (/Draw the worksheet/.test(prompt)) {
    const notebook = (/path: ([^)]+)\)/.exec(prompt) || [])[1];
    const page = Number((/at page (\d+)/.exec(prompt) || [])[1]);
    const read = await tool('read_notebook', { notebook, from: page, to: page });
    const areas = read.split('\n').filter((s) => s.startsWith('- {"id":')).map((s) => JSON.parse(s.slice(2)));
    const figure = areas.find((a) => a.kind === 'figure'), box = areas.find((a) => a.kind === 'box' && !a.filled);
    // A B-H hysteresis loop as one closed curve, in the data coordinates of the figure's axes.
    const loop = await tool('draw', { notebook, page, area: figure.id, items: [
      { type: 'curve', closed: true, points: [[0.95, 0.85], [0.6, 0.78], [0, 0.6], [-0.35, 0.2], [-0.42, 0], [-0.5, -0.3], [-0.95, -0.85],
        [-0.6, -0.78], [0, -0.6], [0.35, -0.2], [0.42, 0], [0.5, 0.3]] },
      { type: 'point', at: [0, 0.6], label: '$B_r$', position: 'nw' },
      { type: 'point', at: [-0.42, 0], label: '$H_c$', position: 'nw' },
      { type: 'text', at: [1.08, 0.14], text: 'H' },
      { type: 'text', at: [0.12, 1.08], text: 'B' },
      { type: 'line', from: [0.95, 0.85], to: [0, 0.85], dashed: true },
    ] });
    // A buck converter in 0..1 box coordinates.
    const buck = await tool('draw', { notebook, page, area: box.id, items: [
      { type: 'symbol', symbol: 'dc_source', id: 'V1', at: [0.08, 0.5], label: '$V_{in}$' },
      { type: 'symbol', symbol: 'switch', id: 'S1', at: [0.25, 0.12], label: 'S', position: 's' },
      { type: 'symbol', symbol: 'diode', id: 'D1', at: [0.42, 0.5], rotation: 270, label: 'D' },
      { type: 'symbol', symbol: 'inductor', id: 'L1', at: [0.58, 0.12], label: 'L', position: 's' },
      { type: 'symbol', symbol: 'capacitor', id: 'C1', at: [0.75, 0.5], rotation: 90, label: 'C' },
      { type: 'symbol', symbol: 'resistor', id: 'R1', at: [0.9, 0.5], rotation: 90, label: 'R = 10 Ω' },
      ...[[0.42, 0.12], [0.42, 0.88], [0.75, 0.12], [0.75, 0.88]].map((at, i) => ({ type: 'symbol', symbol: 'node', id: 'N' + (i + 1), at })),
      ...[['V1.+', 'S1.1'], ['S1.2', 'L1.1'], ['D1.k', 'N1.1'], ['L1.2', 'N3.1'], ['N3.1', 'C1.1'], ['N3.1', 'R1.1'],
        ['V1.-', 'N2.1'], ['N2.1', 'D1.a'], ['N2.1', 'N4.1'], ['N4.1', 'C1.2'], ['N4.1', 'R1.2']].map(([from, to]) => ({ type: 'wire', from, to })),
    ] });
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `${read}\n${loop}\n${buck}` }] } });
  } else if (opt('--resume')) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `resumed ${session}` }] } });
  } else {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__studynotes__list_notebooks', input: {} }] } });
    const list = text(await rpc('tools/call', { name: 'list_notebooks', arguments: {} }));
    const path = (/path: ([^)]+)\)/.exec(prompt) || [])[1];
    const page = (/at page (\d+)/.exec(prompt) || [])[1];
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__studynotes__add_text', input: { page } }] } });
    const added = text(await rpc('tools/call', { name: 'add_text', arguments: { notebook: path, page: Number(page), text: 'Written by the chat' } }));
    out({ type: 'assistant', message: { content: [{ type: 'text', text: `Notebooks:\n${list}\n${added}\n${flags}` }] } });
  }
  srv.kill();
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id: session, total_cost_usd: 0 });
});
