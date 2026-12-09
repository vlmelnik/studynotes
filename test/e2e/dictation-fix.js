// AI correction of dictated text with a fake Claude CLI (fixtures/fake-claude-fix.js):
// the spoken words show at once and are corrected later without moving the
// caret; Ctrl+Z brings them back; an edited phrase, another notebook or a
// failed answer keep them; the switch in Settings and the Pro gate.
// usage: xvfb-run -a -s "-screen 0 1600x1000x24" node test/e2e/dictation-fix.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { wav } = require('./harness/voice');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-dfix-'));
  const logFile = path.join(tmp, 'fix.jsonl'), holdFile = path.join(tmp, 'hold');
  const script = path.join(root, 'test', 'e2e', 'fixtures', 'fake-claude-fix.js');
  let claude = script;
  if (process.platform === 'win32') {
    claude = path.join(tmp, 'fake-claude-fix.cmd');
    fs.writeFileSync(claude, `@"${process.execPath}" "${script}" %*\r\n`);
  }
  const env = { STUDYNOTES_SPEECH_FAKE: '1', STUDYNOTES_CLAUDE_BIN: claude, STUDYNOTES_FAKE_FIX_LOG: logFile, STUDYNOTES_FAKE_FIX_HOLD: holdFile };
  wav(path.join(tmp, 'voice.wav'));
  const { app, win, ed } = await launch({
    tmp, env, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(tmp, 'voice.wav')}`],
  });

  const log = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const asked = () => log().filter((e) => e.prompt);
  const until = async (ok, ms = 15000) => { const end = Date.now() + ms; while (!(await ok())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 50)); } return true; };
  const hold = () => fs.writeFileSync(holdFile, '');
  const release = () => fs.rmSync(holdFile, { force: true });
  const idle = () => ed(() => window.__first.dictationFixes.queue.then(() => null));
  const setting = (change) => ed(async (c) => {
    const s = window.__app.settings;
    if ('ai' in c) s.ai = c.ai;
    if ('speech' in c) s.speech = { ...s.speech, ...c.speech };
    window.__app.saveSettings();
    await window.__app.saveSettings.flush();
  }, change);
  // a new box on the next free line, as the mic button does
  const target = () => ed(() => {
    const e = window.__app.active;
    e.finishEditing(true);
    document.activeElement?.blur?.();
    window.__target = e.dictationTarget();
    window.__box = e.textEdit.id;
  });
  const say = (words) => ed((w) => window.__target.insert(w), words);
  const text = (id) => ed((id) => { const e = window.__first; return e.pageData(e.pages[0].id).texts.find((t) => t.id === (id || window.__box))?.text ?? null; }, id);
  // the words are in the box and the CLI has the question, answer held back
  const sayHeld = async (words) => { hold(); const n = asked().length; await say(words); return until(() => asked().length > n); };
  const answered = async () => { release(); await idle(); };
  const boxEl = () => ed(() => document.querySelector(`.textbox[data-id="${window.__box}"]`).textContent);
  const claudeOn = { enabled: true, via: 'claudecode' };

  await win.waitForFunction(() => window.__app && document.querySelector('.library'));
  const [first, second] = await ed(async () => {
    const r = await window.api.createNotebook('', { title: 'Correction', paper: 'lined', pageCount: 1 });
    const other = await window.api.createNotebook('', { title: 'Other', paper: 'lined', pageCount: 1 });
    await window.__app.openNotebook(r);
    return [r, other];
  });
  await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
  await ed(() => {
    const e = window.__first = window.__app.active;
    e.addText(e.pages[0].id, { id: 'head', x: 60, y: 60, w: 300, fs: 16, c: '#1c1c1e', text: 'Buck converter', html: '<b>Buck converter</b>', ff: 'carlito' });
    e.finishEditing(true);
  });
  await setting({ ai: claudeOn, speech: { enabled: true, model: 'base', live: false } });

  // ---- raw at once, corrected later ----
  await target();
  await sayHeld('the mose fet switches');
  check('the spoken words are in the box at once', await boxEl() === 'the mose fet switches', await boxEl());
  await answered();
  check('the corrected phrase takes their place', await boxEl() === 'The MOSFET switches.' && await text() === 'The MOSFET switches.', await text());
  check('a brief highlight, gone again', await until(() => ed(() => CSS.highlights.has('dict-fix')), 3000) && await until(() => ed(() => !CSS.highlights.has('dict-fix')), 4000));
  const request = asked()[0];
  check('sent: the phrase, the nearby page text and the notebook\'s terms', request.phrase === 'the mose fet switches' && /<page>[^]*Buck converter[^]*<\/page>/.test(request.prompt) && /<terms>\n[^\n]*Buck/.test(request.prompt), request.prompt);
  const { args, cwd } = log().find((e) => e.start && e.pid === request.pid);
  check('the CLI runs with no tools, no MCP and no user settings, in a folder of its own', args[args.indexOf('--tools') + 1] === '' && args.includes('--strict-mcp-config') && !args.includes('--mcp-config') && args.includes('--safe-mode') && path.basename(cwd) === 'dictation-fix', JSON.stringify({ args, cwd }));

  // ---- Ctrl+Z: back to the spoken words, then they go ----
  await win.keyboard.press('Control+z');
  const undone = await boxEl();
  const collapsed = await ed(() => getSelection().isCollapsed);
  await win.keyboard.press('Control+z');
  check('Ctrl+Z brings the spoken words back, nothing selected', undone === 'the mose fet switches' && collapsed, JSON.stringify([undone, collapsed]));
  check('the next Ctrl+Z removes them', await boxEl() === '', await boxEl());

  // ---- typing while the answer is on its way ----
  await target();
  await sayHeld('the pulse with is high');
  await win.keyboard.type(' tail');
  await win.keyboard.press('Home');
  await answered();
  check('typed text stays, the phrase before it is corrected', await boxEl() === 'The pulse width is high. tail', await boxEl());
  await win.keyboard.type('X');
  check('the caret did not move', await boxEl() === 'XThe pulse width is high. tail', await boxEl());
  await win.keyboard.press('Control+z');
  await win.keyboard.press('Control+z');
  const back = await boxEl();
  await win.keyboard.type('Y');
  check('Ctrl+Z after typing: the typing, then the correction; typing on does not eat the phrase', back === 'the pulse with is high tail' && (await boxEl()).replace('Y', '') === back, JSON.stringify([back, await boxEl()]));

  await target();
  await sayHeld('the ripple is small');
  await win.keyboard.type(' and more');
  await answered();
  await win.keyboard.type(' still');
  check('with the caret at the end typing goes on behind the new text', await boxEl() === 'The ripple is small. and more still', await boxEl());

  // ---- an edited phrase is left alone ----
  await target();
  await sayHeld('edit this phrase');
  await ed(() => {
    const el = document.querySelector(`.textbox[data-id="${window.__box}"]`);
    const r = document.createRange(); r.setStart(el.firstChild, 2); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await win.keyboard.type('x');
  await answered();
  check('a phrase edited meanwhile is kept', await text() === 'edxit this phrase', await text());

  // ---- two phrases, in order ----
  await target();
  const before = asked().length;
  await sayHeld('first mose fet');
  await say('then the second');
  await answered();
  const order = asked().slice(before);
  check('phrases are corrected in order, the second with the first corrected before it',
    JSON.stringify(order.map((e) => e.phrase)) === '["first mose fet","then the second"]' && order[1].prompt.includes('First MOSFET.') && await text() === 'First MOSFET. Then the second.',
    JSON.stringify([order.map((e) => e.phrase), await text()]));

  // ---- clicked away before the answer ----
  await target();
  await sayHeld('away from the box');
  await ed(() => document.activeElement.blur());
  await answered();
  check('a box no longer edited is corrected too', await text() === 'Away from the box.' && await boxEl() === 'Away from the box.', await text());
  const undo = win.getByRole('button', { name: 'Undo (Ctrl+Z)' });
  await undo.click();
  const raw = await text();
  await undo.click();
  check('Undo brings the spoken words back, then removes them', raw === 'away from the box' && await text() === null, JSON.stringify([raw, await text()]));

  // ---- typing in another box meanwhile ----
  await target();
  await sayHeld('other box phrase');
  await ed(() => {
    const e = window.__app.active;
    document.activeElement.blur();
    e.editText(e.pages[0].id, 'head');
    const el = document.querySelector('.textbox[data-id="head"]');
    const r = document.createRange(); r.selectNodeContents(el); r.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await win.keyboard.type(' now');
  await answered();
  await win.keyboard.type('!');
  check('another box being typed in keeps the focus and the caret', await text() === 'Other box phrase.' && await text('head') === 'Buck converter now!', JSON.stringify([await text(), await text('head')]));
  await undo.click();
  const one = [await text(), await text('head')];
  await undo.click();
  const two = [await text(), await text('head')];
  await undo.click();
  const three = [await text(), await text('head')];
  check('Undo steps stay in the order things happened',
    JSON.stringify([one, two, three]) === JSON.stringify([['Other box phrase.', 'Buck converter now'], ['other box phrase', 'Buck converter now'], ['other box phrase', 'Buck converter']]),
    JSON.stringify([one, two, three]));

  // ---- another notebook: the words stay as spoken ----
  await target();
  await sayHeld('stays as spoken');
  await ed((rel) => window.__app.openNotebook(rel), second);
  await answered();
  check('after switching to another notebook the phrase is kept', await text() === 'stays as spoken', await text());
  await ed((rel) => window.__app.openNotebook(rel), first);
  await win.waitForFunction(() => window.__app.active === window.__first && window.__app.active.viewer.views.size > 0);

  // ---- no usable answer ----
  for (const words of ['failphrase here', 'translatephrase here', 'signedoutphrase here']) {
    await target();
    const n = asked().length;
    await say(words);
    await until(() => asked().length > n);
    await idle();
    check(`no usable answer keeps the words (${words.split('phrase')[0]})`, await text() === words, await text());
  }
  check('silently', await win.locator('.toast.error').count() === 0);

  // ---- switched off, or another assistant ----
  const silent = async (change, name) => {
    await setting(change);
    await target();
    const n = log().length;
    await say('mose fet stays');
    await idle();
    check(name, await text() === 'mose fet stays' && log().length === n, await text());
  };
  await silent({ speech: { aiFix: false } }, 'switched off in the settings: nothing is sent');
  await silent({ speech: { aiFix: true }, ai: { ...claudeOn, engine: 'codex' } }, 'chat with Codex: nothing is sent');
  await silent({ ai: { ...claudeOn, enabled: false } }, 'no AI assistant: nothing is sent');
  await setting({ ai: claudeOn });

  // ---- with the microphone ----
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('speech:transcribe');
    ipcMain.handle('speech:transcribe', () => ({ text: 'spoken mose fet', language: 'english' }));
  });
  await ed(() => { window.__app.active.finishEditing(true); });
  const starts = log().filter((e) => e.start).length, questions = asked().length;
  const mic = win.locator('.tb-right .mic-btn');
  await mic.click();
  const start = win.locator('.mic-pop').getByRole('button', { name: /Start/ });
  if (await start.isVisible()) await start.click();
  const ready = await until(() => log().filter((e) => e.start).length > starts, 10000) && asked().length === questions;
  check('a click on the microphone starts the CLI before the first phrase', ready, JSON.stringify([log().filter((e) => e.start).length - starts, asked().length - questions]));
  check('dictated phrases are corrected', await until(() => ed(() => [...document.querySelectorAll('.textbox')].some((el) => el.textContent.includes('Spoken MOSFET.'))), 25000));
  await mic.click();
  await win.waitForFunction(() => !document.querySelector('.mic-btn.on'), null, { timeout: 15000 });
  await idle();
  const alive = () => [...new Set(log().map((e) => e.pid))].filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  check('after dictation no CLI is left running', await until(() => alive().length === 0, 10000), JSON.stringify(alive()));

  // ---- the switch in Settings ----
  await ed(() => window.__app.showSettings('addons'));
  const card = win.locator('.addon', { hasText: 'Speech to text' });
  await card.getByRole('button', { name: 'Settings' }).click();
  const row = win.locator('.addon-detail .sp-fix');
  const box = row.locator('input');
  check('Settings: on by default, and says what is sent where', await box.isChecked() && await box.isEnabled() && /phrase and the nearby text .* sent to Claude/.test(await row.textContent()), await row.textContent());
  await box.click();
  check('Settings: the switch turns it off', await ed(() => window.__app.settings.speech.aiFix) === false);
  await box.click();
  await ed(() => window.__app.showSettingsSection('ai'));
  await ed(() => { window.__app.settings.ai = { enabled: true, via: 'api' }; });
  await ed(() => window.__app.showSettingsSection('addons'));
  await card.getByRole('button', { name: 'Settings' }).click();
  check('Settings: without Claude Code the switch is off and says why', !(await box.isChecked()) && await box.isDisabled() && /Needs the AI assistant/.test(await row.textContent()), await row.textContent());
  await win.getByRole('button', { name: 'Done', exact: true }).click();
  await setting({ ai: claudeOn });
  await app.close();

  // ---- without Pro nothing is sent ----
  const locked = await launch({ tmp, env: { ...env, STUDYNOTES_PRO_LOCKED: '1' } });
  const count = log().length;
  const reply = await locked.ed(async () => [await window.api.dictationFixStart(), await window.api.dictationFix({ phrase: 'mose fet', page: '', terms: [] })]);
  check('without Pro: no process, no answer', JSON.stringify(reply) === '[false,null]' && log().length === count, JSON.stringify(reply));
  await locked.app.close();

  release();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
  finish(errors);
})();
