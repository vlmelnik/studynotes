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
  let { app, win, ed } = await launch({ tmp, env });
  try {
    await win.waitForFunction(() => document.querySelector('.library'));
    check('a stable version without a key: no Pro', (await ed(() => window.__app.info.pro)).pro === false);
    // the AI assistant is Pro: the panel says so instead of the chat
    await ed(async () => { const r = await window.api.createNotebook('', { title: 'P', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    const aiText = () => ed(() => { const e = window.__app.active; e.aiPanel.close(); e.aiPanel.open(); return document.querySelector('.ai-empty, .chat-input') ? (document.querySelector('.ai-empty') || {}).textContent || 'chat' : ''; });
    check('without Pro the AI panel says it is part of Pro', /part of StudyNotes Pro/.test(await aiText()), await aiText());
    await ed(() => window.__app.active.aiPanel.close());
    await ed(() => window.__app.showSettings('general'));
    const field = win.getByLabel('StudyNotes Pro key');
    await field.waitFor();
    const hint = () => field.locator('xpath=ancestor::div[contains(@class,"field")]').locator('.hint').textContent();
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
    await win.getByRole('button', { name: 'Done', exact: true }).click();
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
