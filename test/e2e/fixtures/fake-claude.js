#!/usr/bin/env node
// A stand-in for Claude Code in tests (STUDYNOTES_CLAUDE_BIN): reads the prompt
// from stdin, talks to the StudyNotes MCP server named in --mcp-config exactly
// like Claude Code would, and prints stream-json events.
const fs = require('fs');
const { spawn } = require('child_process');

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const out = (ev) => process.stdout.write(JSON.stringify(ev) + '\n');
let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', async () => {
  // with attachments StudyNotes sends one stream-json user message (text, images, documents)
  let content = [];
  if (opt('--input-format') === 'stream-json') {
    content = JSON.parse(prompt.trim().split('\n')[0]).message.content;
    prompt = content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  }
  const session = opt('--resume') || 'sess-1';
  out({ type: 'system', subtype: 'init', session_id: session, model: opt('--model') || 'default' });
  if (/not signed in test/.test(prompt)) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid API key · Please run /login', session_id: session }); return; }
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
  } else if (/transcript test/.test(prompt)) {
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'got: ' + ((/fake transcript: [^\n]+/.exec(prompt) || ['nothing'])[0]) }] } });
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
