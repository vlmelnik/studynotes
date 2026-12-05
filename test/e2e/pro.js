// StudyNotes Pro: without a key the free features (a stable version), a key
// signed by StudyNotes turns Pro on, a wrong key is refused; test builds open all.
// Keys here are signed with a test pair (development builds only accept it).
// usage: node test/e2e/pro.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { makeKey } = require(path.join(root, 'tools', 'licence', 'make-key.js'));

(async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = { STUDYNOTES_PRO_LOCKED: '1', STUDYNOTES_PRO_VERSION: '1.9.0', STUDYNOTES_LICENCE_TEST_PUBLIC_KEY: pub };
  let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-pro-'));
  fs.mkdirSync(path.join(tmp, 'u'));
  fs.writeFileSync(path.join(tmp, 'u', 'config.json'), JSON.stringify({
    settings: { extensions: { enabled: { 'rich-paste': false } } },
  }));
  let { app, win, ed } = await launch({ tmp, env });
  try {
    await win.waitForFunction(() => document.querySelector('.library'));
    check('a stable version without a key: no Pro', (await ed(() => window.__app.info.pro)).pro === false);
    // The notebook button takes free users to the AI settings.
    await ed(async () => { const r = await window.api.createNotebook('', { title: 'P', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    const aiText = () => ed(() => { const e = window.__app.active; e.aiPanel.close(); e.aiPanel.open(); return document.querySelector('.ai-empty, .chat-input') ? (document.querySelector('.ai-empty') || {}).textContent || 'chat' : ''; });
    await win.locator('.ai-btn').click();
    const settings = win.getByRole('dialog', { name: 'Settings' });
    const getPro = settings.getByRole('button', { name: 'Get StudyNotes Pro' });
    check('without Pro the notebook button opens the locked AI settings', await getPro.isVisible() &&
      await settings.getByText('The AI assistant is part of StudyNotes Pro', { exact: true }).isVisible() &&
      await settings.getByRole('switch').count() === 0);
    await settings.getByRole('button', { name: 'What does it do?' }).click({ timeout: 5000 });
    const description = win.getByRole('dialog', { name: 'What does it do?' });
    check('AI settings explains the assistant in a built-in dialog', await description.getByText(/Ask about your notes/).isVisible());
    await description.getByRole('button', { name: 'Close', exact: true }).click();
    await settings.getByRole('button', { name: 'Done' }).click();
    check('without Pro rich paste is enabled even if previously switched off', await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Formula: $x^2$', html: '', files: [] });
      return e.pageData(e.pages[0].id).texts.some((t) => t.html?.includes('rich-paste:math'));
    }));
    check('without Pro manual OCR can start from the search panel', await ed(() => {
      const e = window.__app.active;
      const btn = e.searchPanel.ocrBtn;
      btn.click();
      return !btn.querySelector('.pro-tag') && [...document.querySelectorAll('.toast')].some((t) => /PDF is still loading/.test(t.textContent));
    }));
    // the other neural features: a short note instead, nothing runs; left-over settings do nothing
    const gate = (what) => ed(async (w) => {
      document.querySelectorAll('.toast').forEach((t) => t.remove());
      const e = window.__app.active;
      if (w === 'mic') document.querySelector('.mic-btn').click();
      if (w === 'editable') await e.makePageEditable(0);
      if (w === 'bg') await e.removePictureBackground(e.pages[0].id, 'none');
      if (w === 'ink') e.liveInk.toggle();
      await new Promise((r) => setTimeout(r, 50));
      return [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ');
    }, what);
    check('without Pro dictation says it is Pro', /Speech to text – part of StudyNotes Pro/.test(await gate('mic')));
    check('without Pro "Make text editable" says it is Pro', /Editable scans – part of StudyNotes Pro/.test(await gate('editable')));
    check('without Pro "Remove background" says it is Pro', /Remove background – part of StudyNotes Pro/.test(await gate('bg')));
    check('without Pro "Handwriting becomes text" stays off', /Handwriting becomes text – part/.test(await gate('ink')) && !(await ed(() => window.__app.active.liveInk.on)));
    check('without Pro the Claude app tools refuse', /part of StudyNotes Pro/.test(await ed(async () => { const a = window.__app; const was = a.settings.mcp; a.settings.mcp = true; try { await a.mcp.run('list_notebooks', {}); return 'ran'; } catch (err) { return err.message; } finally { a.settings.mcp = was; } })));
    check('without Pro a saved "Text area" lasso selects as usual', await ed(() => { const e = window.__app.active; e.toolState.lasso = { mode: 'text' }; e.setTool('lasso'); const chip = [...document.querySelectorAll('.opt-chip')].find((c) => /Text area/.test(c.textContent)); return !!chip && !chip.classList.contains('active') && !!chip.querySelector('.pro-tag'); }));
    check('a live-ink setting from a test build does nothing without Pro', await ed(() => { const e = window.__app.active; e.settings.liveInk = true; const on = e.liveInk.on; e.settings.liveInk = false; return on === false; }));
    await ed(() => window.__app.showSettings('addons'));
    const invite = win.getByText('Unlock with StudyNotes Pro', { exact: true });
    check('every add-on is locked without Pro', await invite.isVisible() &&
      await win.locator('.addon').count() === 4 && await win.locator('.addon .pro-tag').count() === 4 &&
      await win.locator('.addon input:enabled').count() === 0);
    await win.locator('.settings-tab[data-key=ai]').click();
    await getPro.click();
    const field = win.getByLabel('StudyNotes Pro key');
    await field.waitFor();
    const hint = () => field.locator('xpath=ancestor::div[contains(@class,"field")]').locator('.pro-status').textContent();
    check('Settings says what works without a key', /Without a key/.test(await hint()), await hint());
    await field.fill(makeKey(crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { name: 'Forged' }));
    await win.getByRole('button', { name: 'Apply', exact: true }).click();
    await win.waitForTimeout(300);
    check('a key from another key pair is refused', /not signed/.test(await hint()) && (await ed(() => window.__app.info.pro)).pro === false, await hint());
    const key = makeKey(priv, { name: 'Beta tester' });
    await field.fill(key.slice(0, 30) + '\n' + key.slice(30));
    await win.getByRole('button', { name: 'Apply', exact: true }).click();
    await win.waitForTimeout(300);
    check('a StudyNotes key turns Pro on (copied with a line break too)', /Pro is on – Beta tester/.test(await hint()) && (await ed(() => window.__app.info.pro)).pro === true, await hint());
    for (const section of ['ai', 'addons']) {
      await win.locator(`.settings-tab[data-key=${section}]`).click();
      check(`${section} replaces the invitation with a thank-you after activation`, await win.getByText('StudyNotes Pro is on – thank you', { exact: true }).isVisible());
    }
    check('Pro unlocks the add-ons', await win.locator('.addon .pro-tag').count() === 0 &&
      await win.locator('.addon input:enabled').count() === 3);
    await settings.locator('.settings-tab[data-key=ai]').click();
    check('with Pro the notebook button starts hidden when the switch is off', !await win.locator('.ai-btn').isVisible());
    const showAi = settings.getByRole('switch', { name: 'AI button in notebooks' });
    await showAi.press('Space');
    check('enabling the AI button updates the open notebook immediately', await win.locator('.ai-btn').isVisible());
    await showAi.press('Space');
    check('disabling the AI button hides it immediately', !await win.locator('.ai-btn').isVisible());
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
    check('with Pro the AI panel offers its set-up, not the Pro note', !/part of StudyNotes Pro/.test(await aiText()), await aiText());
    await ed(() => window.__app.active.aiPanel.close());
    await app.close();
    // after a restart the key is still there
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.waitForFunction(() => document.querySelector('.library'));
    check('after a restart Pro stays on', (await ed(() => window.__app.info.pro)).pro === true);
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    // a test build: everything open without a key
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-pro-'));
    ({ app, win, ed } = await launch({ tmp, env: { ...env, STUDYNOTES_PRO_VERSION: '1.9.0-beta.6' } }));
    await win.waitForFunction(() => document.querySelector('.library'));
    const p = await ed(() => window.__app.info.pro);
    check('a test build (1.9.0-beta.6) opens everything without a key', p.pro === true && p.reason === 'test build', JSON.stringify(p));
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
