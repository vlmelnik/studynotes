// Claude (MCP): the app is switched on in Settings, "Connect Claude Desktop"
// writes Claude's config, then the bridge is started exactly as Claude
// Desktop would start it (command, args and env from that config) and speaks
// MCP over stdin/stdout: list, read, search, add text, add a page, bookmark,
// errors, undo in the app, switching off.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/mcp.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { worksheetPdf } = require('../fixtures/worksheet');

function bridge(cfg, env) {
  const p = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  const waiting = new Map();
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); }
    }
  });
  let id = 0;
  const send = (method, params) => new Promise((resolve, reject) => {
    const my = ++id;
    const t = setTimeout(() => reject(new Error('no answer to ' + method)), 20000);
    waiting.set(my, (m) => { clearTimeout(t); resolve(m); });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: my, method, params }) + '\n');
  });
  const call = async (name, args) => {
    const r = await send('tools/call', { name, arguments: args });
    if (r.error) return { error: r.error.message };
    return { text: r.result.content.map((c) => c.text).join('\n'), isError: !!r.result.isError };
  };
  return { p, send, call, notify: (method) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'), close: () => p.stdin.end() };
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-mcp-'));
  const pipe = process.platform === 'win32' ? `\\\\.\\pipe\\sn-mcp-test-${process.pid}` : path.join(tmp, 'mcp.sock');
  const claudeCfg = path.join(tmp, 'Claude', 'claude_desktop_config.json');
  fs.mkdirSync(path.dirname(claudeCfg), { recursive: true });
  fs.writeFileSync(claudeCfg, JSON.stringify({ mcpServers: { other: { command: 'other.exe' } }, theme: 'dark' }));
  const pdf = path.join(tmp, 'Power electronics.pdf');
  execFileSync(process.execPath, [path.join(root, 'scripts', 'make-test-pdf.js'), pdf, '3'], { stdio: 'ignore' });
  const env = { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_CLAUDE_CONFIG: claudeCfg };
  const { app, win, ed } = await launch({ tmp, env });
  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  const rel = await ed(async (f) => (await window.api.importFiles('', [f]))[0], pdf);
  // open once so the PDF text is indexed, then close it again
  await ed((r) => window.__app.openNotebook(r), rel);
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  await win.waitForTimeout(2500);
  await ed(() => window.__app.active.flush());
  await win.keyboard.press('Control+w');
  await win.waitForTimeout(500);

  // ---- settings: off by default, switch on, connect Claude Desktop ----
  await ed(() => window.__app.showSettings('ai'));
  await win.getByLabel('Chat with', { exact: true }).click();
  await win.getByRole('menuitemradio', { name: 'Claude app' }).click();
  const toggle = win.getByRole('switch', { name: 'Claude (MCP)' });
  check('Claude access is off by default', !(await toggle.isChecked()));
  await toggle.press('Space');
  await win.waitForTimeout(500);
  check('the switch turns it on', await toggle.isChecked() && await ed(() => window.__app.settings.mcp === true));
  await win.getByRole('button', { name: 'Connect Claude Desktop' }).click();
  await win.locator('.mcp-line').first().waitFor();
  await win.waitForTimeout(1500);
  const testLines = await win.locator('.mcp-line').allTextContents();
  check('after connecting, the test shows the config entry and the bridge answering', testLines.some((l) => l.startsWith('Connected in')) && testLines.some((l) => /bridge answers: 11 tools/.test(l)), JSON.stringify(testLines));
  await win.waitForTimeout(500);
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  const cfgAll = JSON.parse(fs.readFileSync(claudeCfg, 'utf8'));
  const cfg = cfgAll.mcpServers && cfgAll.mcpServers.studynotes;
  check('Claude Desktop config: StudyNotes added, other entries kept, backup written',
    cfg && cfg.env.ELECTRON_RUN_AS_NODE === '1' && /mcp-bridge\.js$/.test(cfg.args[0]) && cfgAll.mcpServers.other && cfgAll.theme === 'dark' && fs.existsSync(claudeCfg + '.bak'), JSON.stringify(cfgAll));

  // ---- the bridge, started like Claude Desktop does ----
  const b = bridge(cfg, { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_MCP_NO_LAUNCH: '1' });
  const init = await b.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  b.notify('notifications/initialized');
  check('initialize: StudyNotes answers with its version', init.result && init.result.serverInfo.name === 'StudyNotes' && init.result.protocolVersion === '2025-06-18', JSON.stringify(init));
  const list = await b.send('tools/list', {});
  check('tools/list includes fill_answers and draw', list.result.tools.length === 11 && ['fill_answers', 'draw'].every((n) => list.result.tools.some((t) => t.name === n)), list.result.tools.map((t) => t.name).join(' '));

  const nbs = await b.call('list_notebooks', {});
  check('list_notebooks names the notebook and its pages', nbs.text.includes('Power electronics') && nbs.text.includes('3 pages'), nbs.text);
  const read = await b.call('read_notebook', { notebook: 'power electronics' });
  check('read_notebook (closed notebook): pages with their PDF text', /## Page 1/.test(read.text) && /## Page 3/.test(read.text) && /Lecture page 2/.test(read.text), read.text.slice(0, 300));
  const found = await b.call('search_notes', { query: 'Lecture page 3' });
  check('search_notes finds the page', /page 3/.test(found.text), found.text.slice(0, 200));
  const worksheet = path.join(tmp, 'Practice worksheet.pdf');
  fs.writeFileSync(worksheet, await worksheetPdf());
  const worksheetRel = await ed(async (f) => (await window.api.importFiles('', [f]))[0], worksheet);
  const unread = await b.call('read_notebook', { notebook: worksheetRel });
  check('read_notebook finds worksheet areas before first open',
    !unread.isError && /"id":"p1:a1","kind":"box"/.test(unread.text) && /"kind":"figure"/.test(unread.text)
      && await ed(() => !window.__app.active), unread.text.slice(0, 350));

  const page = await b.call('add_page', { notebook: 'Power electronics', after: 3, title: 'Exam questions' });
  const pages = await ed(() => { const e = window.__app.active; const p = e.pages[3]; return { n: e.pages.length, bm: !!(p && p.bm), title: p && e.pageData(p.id).texts[0] && e.pageData(p.id).texts[0].text }; });
  check('add_page: new page 4 with a bookmarked title', !page.isError && pages.n === 4 && pages.bm && pages.title === 'Exam questions', JSON.stringify(pages));
  const added = await b.call('add_text', { notebook: 'Power electronics', page: 4, text: 'Summary: a buck converter lowers the voltage.\n\nDuty cycle D = Uout / Uin' });
  const reread = await b.call('read_notebook', { notebook: 'Power electronics', from: 4, to: 4 });
  check('add_text writes on the new paper page and read_notebook sees the text',
    !added.isError && reread.text.includes('Duty cycle D') && !reread.text.includes('## Page 1'), reread.text.slice(0, 300));
  const pdfRefusal = await b.call('add_text', { notebook: 'Power electronics', page: 2, text: 'Summary' });
  check('add_text refuses PDF pages', pdfRefusal.isError && /fill_answers/.test(pdfRefusal.text), pdfRefusal.text);
  await b.call('bookmark_page', { notebook: 'Power electronics', page: 1 });
  check('bookmark_page sets the bookmark', await ed(() => !!window.__app.active.pages[0].bm));

  // a whole plan as one undo step, text boxes named by the ids read_notebook shows
  const boxId = (/\[t:([\w-]+)\] Summary: a buck/.exec(reread.text) || [])[1];
  const plan = await b.call('apply_edit_plan', { notebook: 'Power electronics', plan: { version: 1, ops: [
    { op: 'underline', page: 4, id: boxId, terms: ['buck converter'] }, { op: 'addText', page: 99, text: 'nowhere' } ] } });
  const html = await ed((id) => { const e = window.__app.active; return e.pageData(e.pages[3].id).texts.find((t) => t.id === id)?.html; }, boxId);
  check('apply_edit_plan: applies the valid changes and reports the rest', !!boxId && !plan.isError && /underline 1 term/.test(plan.text) && /page 99 does not exist/.test(plan.text) && /<u>buck converter<\/u>/.test(html), JSON.stringify({ boxId, plan, html }));

  const bad1 = await b.call('read_notebook', { notebook: 'Thermodynamics' });
  const bad2 = await b.call('add_text', { notebook: 'Power electronics', page: 99, text: 'x' });
  const bad3 = await b.call('add_text', { notebook: 'Power electronics', page: 1 });
  check('errors come back as readable results', bad1.isError && /No notebook/.test(bad1.text) && bad2.isError && /does not exist/.test(bad2.text) && bad3.isError && /Missing: text/.test(bad3.text), JSON.stringify([bad1, bad2, bad3]));

  // undo in the app: page, bookmark title, text
  await ed(async () => { const e = window.__app.active; e.tools.clearSelection(true); for (let k = 0; k < 6; k++) e.undo(); }); // page, title, bookmark, text, page 1 bookmark, plan
  await win.waitForTimeout(400);
  const undone = await ed(() => { const e = window.__app.active; return { n: e.pages.length, p2: e.pageData(e.pages[1].id).texts.length, bm1: !!e.pages[0].bm }; });
  check('Ctrl+Z in the app undoes what Claude did', undone.n === 3 && undone.p2 === 0 && !undone.bm1, JSON.stringify(undone));
  b.close();

  // ---- switched off: the pipe closes, a new bridge explains what to do ----
  await ed(() => window.__app.mcp.setEnabled(false));
  const b2 = bridge(cfg, { STUDYNOTES_MCP_PIPE: pipe, STUDYNOTES_MCP_NO_LAUNCH: '1', STUDYNOTES_MCP_WAIT: '800' });
  const off = await b2.send('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  check('off: the bridge answers with what to do', off.error && /switch on "Claude \(MCP\)"/.test(off.error.message), JSON.stringify(off));
  b2.close();
  check('off: remembered in the settings', await ed(() => window.__app.settings.mcp === false));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
