#!/usr/bin/env node
// A stand-in for the Codex CLI in tests (STUDYNOTES_CODEX_BIN): `codex exec
// [resume ID] --json … -c mcp_servers.studynotes.… - < prompt`. Talks to the
// StudyNotes MCP server from the -c overrides and prints Codex's JSON events.
const { spawn } = require('child_process');
const args = process.argv.slice(2);
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const fs = require('fs');
const signedIn = process.env.FAKE_CODEX_SIGNED_IN;
if (args[0] === '--version') { console.log('codex-cli 0.120.0'); process.exit(0); }
if (args[0] === 'login' && args[1] === '--device-auth' && signedIn) {
  fs.writeFileSync(signedIn + '.pid', String(process.pid));
  console.error('https://auth.openai.com/codex/device');
  console.error('ABCD-12345');
  console.error('<b>untrusted output</b>');
  setInterval(() => { if (fs.existsSync(signedIn)) process.exit(0); }, 100);
} else if (args[0] === 'logout' && signedIn) {
  fs.rmSync(signedIn, { force: true });
  process.exit(0);
}
const conf = {};
for (let i = 0; i < args.length; i++) if (args[i] === '-c') { const [k, ...v] = args[i + 1].split('='); conf[k] = v.join('='); }
const toml = (v) => JSON.parse(v.replace(/^\{(.*)\}$/, (m, b) => '{' + b.replace(/(\w+)=/g, '"$1":') + '}'));
let prompt = '';
process.stdin.setEncoding('utf8');
if (args[0] === 'app-server') {
  const efforts = (list) => list.map((reasoningEffort) => ({ reasoningEffort }));
  const data = [
    { model: 'gpt-t-sol', displayName: 'GPT-T Sol', hidden: false, isDefault: true, supportedReasoningEfforts: efforts(['low', 'medium', 'high']), defaultReasoningEffort: 'low' },
    { model: 'gpt-t-luna', displayName: 'GPT-T Luna', hidden: false, supportedReasoningEfforts: efforts(['low', 'medium']), defaultReasoningEffort: 'medium' },
    { model: 'gpt-t-hidden', displayName: 'Hidden', hidden: true, supportedReasoningEfforts: [] },
  ];
  let buf = '';
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (m.id == null) continue;
      if (m.method === 'account/read') {
        const account = !signedIn || fs.existsSync(signedIn) ? { email: 'student@example.invalid', planType: 'Plus' } : null;
        out({ id: m.id, result: { account } });
        continue;
      }
      out({ id: m.id, result: m.method === 'model/list' ? { data } : m.method === 'config/read' ? { config: { model_reasoning_effort: 'medium' } } : {} });
    }
  });
}
process.stdin.on('data', (c) => { prompt += c; });
process.stdin.on('end', async () => {
  if (args[0] !== 'exec') return;
  const thread = args[1] === 'resume' ? args[2] : 'thread-1';
  out({ type: 'thread.started', thread_id: thread });
  out({ type: 'turn.started' });
  const srv = spawn(toml(conf['mcp_servers.studynotes.command']), toml(conf['mcp_servers.studynotes.args']), { env: { ...process.env, ...toml(conf['mcp_servers.studynotes.env']) }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '', n = 0;
  const waiting = new Map();
  srv.stdout.setEncoding('utf8');
  srv.stdout.on('data', (c) => { buf += c; for (let i; (i = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); const w = waiting.get(m.id); if (w) { waiting.delete(m.id); w(m); } } });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; waiting.set(id, r); srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  out({ type: 'item.started', item: { id: 'i1', type: 'mcp_tool_call', server: 'studynotes', tool: 'list_notebooks', arguments: {}, status: 'in_progress' } });
  const r = await rpc('tools/call', { name: 'list_notebooks', arguments: {} });
  const text = r.result ? r.result.content.map((c) => c.text).join('\n') : r.error.message;
  out({ type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: `codex: images=${args.filter((a) => a === '--image').length} sandbox=${args[args.indexOf('--sandbox') + 1]} resumed=${args[1] === 'resume'} model=${args.includes('--model') ? args[args.indexOf('--model') + 1] : 'none'} effort=${(conf.model_reasoning_effort || '"none"').slice(1, -1)} ${text.split('\n')[0]}` } });
  out({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  srv.kill();
  process.exit(0);
});
