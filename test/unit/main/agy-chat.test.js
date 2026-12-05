'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { acpUpdate, permission, acpMcp, AgyChat } = require('../../../src/main/agy-chat');

test('antigravity: ACP updates → chat events', () => {
  assert.deepStrictEqual(acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hal' } }), { kind: 'chunk', text: 'Hal' });
  assert.deepStrictEqual(acpUpdate({ sessionUpdate: 'tool_call', name: 'mcp_studynotes_write_notes', rawInput: { a: 1 } }), { kind: 'tool', name: 'write_notes', input: { a: 1 } });
  assert.strictEqual(acpUpdate({ sessionUpdate: 'tool_call_update', status: 'completed' }), null);
  assert.strictEqual(acpUpdate({ sessionUpdate: 'usage_update', used: 5 }), null);
  assert.strictEqual(acpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } }), null);
});

test('antigravity: only the StudyNotes tools are allowed, everything else is refused', () => {
  const options = [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }];
  assert.deepStrictEqual(permission({ toolCall: { name: 'mcp_studynotes_read_notebook' }, options }), { outcome: { outcome: 'selected', optionId: 'allow' } });
  assert.deepStrictEqual(permission({ toolCall: { name: 'run_command' }, options }), { outcome: { outcome: 'selected', optionId: 'no' } });
  assert.deepStrictEqual(permission({ toolCall: { name: 'view_file' }, options: [{ optionId: 'allow', kind: 'allow_once' }] }), { outcome: { outcome: 'cancelled' } });
  assert.deepStrictEqual(permission({ toolCall: { name: 'mcp_other_x' }, options }), { outcome: { outcome: 'selected', optionId: 'no' } });
  // only real StudyNotes tool names, never a title that pretends to be one
  assert.deepStrictEqual(permission({ toolCall: { title: 'mcp_studynotes_read_page' }, options }), { outcome: { outcome: 'selected', optionId: 'no' } });
  assert.deepStrictEqual(permission({ toolCall: { name: 'mcp_studynotes_rm_everything' }, options }), { outcome: { outcome: 'selected', optionId: 'no' } });
});

test('antigravity: the StudyNotes MCP server per session (ACP form of the env)', () => {
  assert.deepStrictEqual(acpMcp({ command: 'C:\\SN\\StudyNotes.exe', args: ['bridge.js'], env: { ELECTRON_RUN_AS_NODE: '1' } }),
    [{ name: 'studynotes', command: 'C:\\SN\\StudyNotes.exe', args: ['bridge.js'], env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] }]);
});

test('antigravity: a turn over ACP with a fake agy (new session, model, text, tools, end)', async () => {
  const path = require('path'), os = require('os'), fs = require('fs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-agy-'));
  const fake = path.join(dir, 'fake-agy.js');
  fs.writeFileSync(fake, `
const rl = require('readline').createInterface({ input: process.stdin });
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const up = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's1', update: u } });
const log = [];
rl.on('line', (l) => { const m = JSON.parse(l);
  if (m.method) log.push(m.method);
  if (m.method === 'initialize') out({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/new') out({ jsonrpc: '2.0', id: m.id, result: { sessionId: 's1', mcp: m.params.mcpServers[0].name } });
  else if (m.method === 'session/set_model') out({ jsonrpc: '2.0', id: m.id, result: {} });
  else if (m.method === 'session/prompt') {
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ich ' } });
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'schreibe.' } });
    out({ jsonrpc: '2.0', id: 900, method: 'session/request_permission', params: { toolCall: { name: 'run_command' }, options: [{ optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    up({ sessionUpdate: 'tool_call', name: 'mcp_studynotes_write_notes', rawInput: { x: 1 } });
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Fertig: ' + log.join(',') } });
    out({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  } else if (m.id === 900) up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '' } });
});`);
  let child = null;
  const chat = new AgyChat({ dir, bridge: () => ({ command: 'x', args: [], env: {} }), launcher: (args, opts) => (child = require('child_process').spawn(process.execPath, [fake], opts)) });
  const evs = [];
  await new Promise((done) => chat.send('r1', { prompt: 'hi', model: 'gemini-4-neon-low', bin: process.execPath }, (ev) => { evs.push(ev); if (ev.kind === 'done') done(); }));
  assert.deepStrictEqual(evs, [
    { kind: 'session', sessionId: 's1' },
    { kind: 'text', text: 'Ich schreibe.' },
    { kind: 'text', text: '⚠ Gemini wanted to use "run_command" – here it may only use the StudyNotes tools. Ask again, or rephrase.' },
    { kind: 'tool', name: 'write_notes', input: { x: 1 } },
    { kind: 'text', text: 'Fertig: initialize,session/new,session/set_model,session/prompt' },
    { kind: 'done', sessionId: 's1' },
  ]);
  // (Windows: the fake agy holds its folder until it has ended)
  if (child.exitCode == null && child.signalCode == null) await new Promise((r) => child.once('exit', r));
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

test('antigravity: the Gemini models from `agy models` (others left out)', () => {
  const { agyModels } = require('../../../src/main/agy-chat');
  assert.deepStrictEqual(agyModels('gemini-4-neon-high\tGemini 4 Neon (High)\r\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\n\n'),
    [{ id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }, { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' }]);
});
