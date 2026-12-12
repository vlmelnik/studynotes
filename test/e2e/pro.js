// StudyNotes Pro: stable builds need a valid key and online activation.
// Keys here are signed with a test pair (development builds only accept it).
// usage: node test/e2e/pro.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { setTimeout: delay } = require('node:timers/promises');
const http = require('http');
const { check, errors, finish } = require('./harness/report');
const { WEB, onDesktop, launch, root } = require('./harness/app');
const { compareRows, PRO_FEATURES, FREE_FEATURES } = require('../../src/shared/pro-features');
const { makeKey } = require(path.join(root, 'tools', 'licence', 'make-key.js'));
const { hash, keyId, proofMessage, purchaseId, verify } = require('../../src/main/licence');

(async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const activation = crypto.generateKeyPairSync('ed25519');
  const key = makeKey(priv, { name: 'Example licensee', expires: '2099-12-31' });
  const shop = crypto.generateKeyPairSync('ed25519');
  const shopPub = shop.publicKey.export({ type: 'spki', format: 'pem' });
  const bought = makeKey(shop.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  let offer = false, paid = false, purchase;
  let response = 'offline';
  let revocations = { version: 0, revoked: [], superseded: [] };
  const requests = [];
  const server = http.createServer(async (req, res) => {
    requests.push(req.url);
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (response === 'offline') return json(503, { code: 'offline' });
    if (req.url === '/v1/licence/revoked') return json(200, revocations);
    if (req.url === '/v1/licence/offer') return json(200, offer ? {
      available: true, price: '12.34', currency: 'EUR', provider: 'paddle',
    } : { available: false });
    const route = req.url.split('/').at(-1);
    if (req.method !== 'POST' || !['activate', 'release', 'claim'].includes(route)) return json(404, {});
    let body = '';
    for await (const chunk of req) body += chunk;
    const posted = JSON.parse(body);
    const der = Buffer.from(posted.publicKey, 'base64url');
    const deviceKey = crypto.createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (posted.device !== hash(der) || posted.idToken ||
        !crypto.verify(null, proofMessage(route, posted), deviceKey, Buffer.from(posted.signature, 'base64url'))) {
      return json(400, { code: 'invalid_key' });
    }
    if (route === 'claim') {
      purchase = purchaseId(posted.reference, posted.device);
      if (!paid) return json(404, { code: 'pending' });
      posted.key = bought;
    }
    if (!verify(posted.key, [pub, shopPub])) return json(400, { code: 'invalid_key' });
    if (route === 'release') return json(200, { released: true });
    if (response === 'cooldown') return json(409, { code: 'in_use', canTransfer: false, transferAt: Date.now() + 86400000 });
    if (response === 'move' && !posted.transfer) return json(409, { code: 'in_use', canTransfer: true, transferAt: Date.now() });
    const data = Buffer.from(JSON.stringify({ v: 1, keyId: keyId(posted.key), device: posted.device, issued: Date.now(), gen: 1 })).toString('base64url');
    const token = data + '.' + crypto.sign(null, Buffer.from(data), activation.privateKey).toString('base64url');
    json(200, { token, accountBound: false, ...(route === 'claim' && { key: bought }) });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const env = {
    STUDYNOTES_PRO_LOCKED: '1', STUDYNOTES_PRO_VERSION: '1.9.0', STUDYNOTES_LICENCE_TEST_PUBLIC_KEY: pub,
    STUDYNOTES_SHOP_TEST_PUBLIC_KEY: shopPub,
    STUDYNOTES_ACTIVATION_TEST_PUBLIC_KEY: activation.publicKey.export({ type: 'spki', format: 'pem' }),
    STUDYNOTES_LICENCE_SERVER_URL: 'http://127.0.0.1:' + server.address().port, STUDYNOTES_SPEECH_FAKE: '1',
    STUDYNOTES_SPEECH_FAKE_MODELS: 'handy-computer/parakeet-ultra-gguf,handy-computer/parakeet-tdt-0.6b-v3-gguf',
  };
  let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-pro-'));
  fs.mkdirSync(path.join(tmp, 'u'));
  const configFile = path.join(tmp, 'u', 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({
    settings: { proKey: key, extensions: { enabled: { 'rich-paste': false } }, speech: { enabled: true, modelId: 'handy-computer/parakeet-ultra-gguf', version: 2 } },
  }));
  let { app, win, ed } = await launch({
    tmp, env, args: WEB ? [] : ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  try {
    await win.waitForFunction(() => document.querySelector('.library'));
    check('a saved key from an earlier version does not unlock Pro without activation',
      (await ed(() => window.__app.info.pro)).reason === (WEB ? 'the key is not signed by StudyNotes' : 'activation_required'));
    if (onDesktop('licence agreement IPC', 'web builds have no licence server')) {
      const gated = await ed(async k => Promise.all([window.api.activatePro(k), window.api.restorePro()]), key);
      check('activation and restore require agreement acceptance before any licence request',
        gated.every(r => r.code === 'agreement') && requests.length === 0);
      await ed(async () => {
        await window.api.setSettings({ agreement: 1 });
        window.__app.settings.agreement = 1;
      });
    }
    // The notebook button takes free users to the AI settings.
    await ed(async () => { const r = await window.api.createNotebook('', { title: 'P', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    let bar, barMic, transcribe;
    if (onDesktop('study dictation', 'native recorder and speech IPC')) {
      [bar] = await Promise.all([
        app.waitForEvent('window'),
        ed(() => { window.api.studyStart({ rel: window.__app.active.rel }); }),
      ]);
      barMic = bar.getByRole('button', { name: 'Spoken note' });
      bar.on('pageerror', (err) => errors.push('study bar: ' + err.message));
      await barMic.click({ timeout: 5000 });
      const lockedMessage = bar.getByText('Dictation – part of StudyNotes Pro', { exact: true });
      check('without Pro the study-bar mic explains the lock', await lockedMessage.waitFor({ timeout: 3000 }).then(() => true, () => false));
      transcribe = () => ed(() => {
        const tone = new Float32Array(16000).map((_, i) => 0.3 * Math.sin(i / 5));
        return window.api.speechTranscribe(tone, {}).then((r) => r.text, (err) => err.message);
      });
      check('without Pro the transcription IPC rejects audio', /part of StudyNotes Pro/.test(await transcribe()));
    }
    const aiText = () => ed(() => { const e = window.__app.active; e.aiPanel.close(); e.aiPanel.open(); return document.querySelector('.ai-empty, .chat-input') ? (document.querySelector('.ai-empty') || {}).textContent || 'chat' : ''; });
    await win.locator('.ai-btn').click();
    const settings = win.getByRole('dialog', { name: 'Settings' });
    const getPro = settings.getByRole('button', { name: 'Get StudyNotes Pro' });
    await win.emulateMedia({ reducedMotion: 'no-preference' });
    const proPage = settings.locator('.pro-page');
    const proTab = settings.locator('.settings-tab[data-key=pro]');
    const unlock = win.getByRole('dialog', { name: 'Pro is unlocked', exact: true });
    const animation = (selector) => unlock.locator(selector).evaluate((el) => getComputedStyle(el).animationName);
    check('without Pro the notebook button opens the locked AI settings', await getPro.isVisible() &&
      await settings.getByText('The AI assistant is part of StudyNotes Pro', { exact: true }).isVisible() &&
      await settings.getByRole('switch').count() === 0);
    await proTab.click();
    check('the Pro tab is a section of Settings, not a window of its own', await proPage.isVisible() &&
      await win.getByRole('dialog').count() === 1 && await proTab.evaluate((el) => el.classList.contains('active')));
    const { pro, free } = WEB ? compareRows(await ed(() => window.__app.info)) : { pro: PRO_FEATURES, free: FREE_FEATURES };
    const rows = proPage.locator('.pro-feature');
    check('the comparison lists every Pro feature with its description and icon',
      await rows.count() === pro.length &&
      (await Promise.all(pro.map(async (f, i) => {
        const row = rows.nth(i);
        return await row.getByText(f.name, { exact: true }).isVisible() &&
          await row.getByText(f.what, { exact: true }).isVisible() &&
          await row.locator('.pro-tile svg path, .pro-tile svg rect').count() > 0;
      }))).every(Boolean));
    check('Pro rows have a dash in the Free column and a check under Pro',
      await rows.locator('.pro-no').count() === pro.length &&
      await rows.locator('.pro-column .pro-yes').count() === pro.length &&
      await rows.locator('td:not(.pro-column) .pro-yes').count() === 0);
    const basics = proPage.locator('.pro-basic');
    check('what is free is checked in both columns', await basics.count() === free.length &&
      await basics.locator('.pro-yes').count() === free.length * 2 && await basics.locator('.pro-no').count() === 0);
    const button = proPage.getByRole('button', { name: 'Get StudyNotes Pro' });
    const [buttonBox, paneBox] = await Promise.all([button.boundingBox(), settings.locator('.settings-pane').boundingBox()]);
    check('the button stays in view and names no price', buttonBox.y + buttonBox.height <= paneBox.y + paneBox.height &&
      await proPage.getByText('one-time purchase', { exact: true }).count() === 1 &&
      !/[€$₽]|\d+[.,]\d\d/.test(await proPage.textContent()));
    const sparkle = () => proPage.locator('.pro-fly').first().evaluate((el) => getComputedStyle(el).animationName);
    check('sparkles fly out of the logo', await sparkle() === 'pro-fly');
    await win.emulateMedia({ reducedMotion: 'reduce' });
    const still = () => proPage.evaluate((el) => el.getAnimations({ subtree: true }).length === 0);
    await win.waitForFunction(() => document.documentElement.dataset.motion === 'calm');
    check('Windows asks for less motion: the stars only fade', await sparkle() === 'pro-fade' &&
      await proPage.locator('.pro-logo').evaluate((el) => getComputedStyle(el).animationName) === 'none');
    const motion = async (value) => {
      await settings.locator('.settings-tab[data-key=general]').click();
      await settings.locator(`[data-motion=${value}]`).click();
      await proTab.click();
    };
    await motion('on');
    check('animations switched on in StudyNotes play although Windows asks for less', await sparkle() === 'pro-fly');
    await motion('off');
    check('animations switched off leave everything still', await still());
    if (onDesktop('settings file dialog', 'Electron dialog stub')) {
      const exported = path.join(tmp, 'settings-import.json');
      fs.writeFileSync(exported, JSON.stringify({ format: 'studynotes-settings', version: 1, settings: { motion: 'on' } }));
      await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, exported);
      await ed(() => window.__app.importSettings());
      await settings.locator('.settings-tab[data-key=general]').click();
      check('imported settings switch the animations at once', await ed(() => document.documentElement.dataset.motion === 'full') &&
        await settings.locator('.chip.active[data-motion]').getAttribute('data-motion') === 'on');
    }
    await motion('system');
    const colours = () => proPage.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]);
    const light = await colours();
    await ed(() => window.__app.setTheme('dark'));
    const dark = await colours();
    await ed(() => window.__app.setTheme('light'));
    const bright = (c) => c.match(/\d+/g).slice(0, 3).reduce((a, b) => a + Number(b), 0) > 384;
    check('the Pro page follows the light and the dark theme', !bright(light[0]) && bright(light[1]) && bright(dark[0]) && !bright(dark[1]), [light, dark]);
    await win.emulateMedia({ reducedMotion: 'no-preference' });
    // a laptop at 150 % scaling: stuck to the bottom, the buttons would hide half of the table
    const size = await win.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await win.setViewportSize({ width: 853, height: 480 });
    const footer = await proPage.locator('.pro-controls').evaluate((el) => getComputedStyle(el).position);
    check('on a low window the Pro buttons scroll with the page', footer === 'static', footer);
    await win.setViewportSize(size);
    await settings.locator('.settings-tab[data-key=ai]').click();
    await settings.getByRole('button', { name: 'What does it do?' }).click({ timeout: 5000 });
    check('AI settings opens the assistant topic in the guide',
      await settings.locator('.guide-detail[data-id="ai"]').getByText(/Ask about your notes/).isVisible());
    await settings.getByRole('button', { name: 'Done' }).click();
    check('without Pro rich paste is enabled even if previously switched off', await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Formula: $x^2$', html: '', files: [] });
      return e.pageData(e.pages[0].id).texts.some((t) => t.html?.includes('rich-paste:math'));
    }));
    if (onDesktop('manual PDF OCR', 'search panel OCR is disabled on web and Android')) check('without Pro manual OCR can start from the search panel', await ed(() => {
      const e = window.__app.active;
      const btn = e.searchPanel.ocrBtn;
      btn.click();
      return !btn.querySelector('.pro-tag') && [...document.querySelectorAll('.toast')].some((t) => /PDF is still loading/.test(t.textContent));
    }));
    if (!onDesktop('licence activation and native add-ons', 'requires desktop test keys, checkout and speech IPC')) {
      await app.close();
      server.close();
      fs.rmSync(tmp, { recursive: true, force: true });
      finish(errors);
    }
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
    await win.locator('.toast-action', { hasText: 'Get StudyNotes Pro' }).click();
    check('a locked notebook feature opens the same section', await proPage.isVisible());
    await settings.getByRole('button', { name: 'Done', exact: true }).click();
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
    await getPro.click();
    check('the locked add-ons open the same section', await proPage.isVisible() && await win.getByRole('dialog').count() === 1);
    await win.locator('.settings-tab[data-key=ai]').click();
    await getPro.click();
    check('the locked AI settings open the same section', await proPage.isVisible());
    await proPage.getByRole('button', { name: 'Get StudyNotes Pro' }).click();
    await win.getByLabel('StudyNotes Pro key').waitFor();
    check('offline offer falls back to key entry', requests.includes('/v1/licence/offer'));
    response = 'ok';
    await proTab.click();
    await proPage.getByRole('button', { name: 'Get StudyNotes Pro' }).click();
    await win.getByLabel('StudyNotes Pro key').waitFor();
    response = 'offline';
    check('the section button leads to the key field', await win.getByLabel('StudyNotes Pro key')
      .evaluate((el) => el === document.activeElement));
    await proTab.click();
    await proPage.getByRole('button', { name: 'I have a key', exact: true }).click();
    const field = win.getByLabel('StudyNotes Pro key');
    await field.waitFor();
    check('key entry reuses the existing Settings dialog and focuses the field', await settings.count() === 1 &&
      await field.evaluate((el) => el === document.activeElement));
    const hint = () => field.locator('xpath=ancestor::div[contains(@class,"field")]').locator('.pro-status').textContent();
    check('Settings explains that the saved key needs activation', /Activate your key/.test(await hint()), await hint());
    await field.fill(makeKey(crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }), { name: 'Forged' }));
    const activate = win.getByRole('button', { name: 'Activate', exact: true });
    await activate.click();
    await win.getByText('the key is not signed by StudyNotes', { exact: true }).waitFor();
    check('a key from another key pair is refused', /not signed/.test(await hint()) && (await ed(() => window.__app.info.pro)).pro === false, await hint());
    await field.fill(key.slice(0, 30) + '\n' + key.slice(30));
    await activate.click();
    await win.getByText('Activation is unavailable. Check your connection and try again.').waitFor();
    check('a valid key alone cannot activate offline', (await ed(() => window.__app.info.pro)).pro === false);
    response = 'cooldown';
    await activate.click();
    await win.getByText(/This computer looks new to StudyNotes Pro. You can move Pro on/).waitFor();
    const move = win.getByRole('button', { name: 'Move Pro to this computer' });
    check('a locked transfer shows a date and no move button', !await move.isVisible());
    response = 'move';
    await activate.click();
    await move.click();
    const activated = win.getByText('Activated on this computer', { exact: true });
    await activated.waitFor();
    check('status names the licensee and expiry', /Example licensee.*2099-12-31/.test(await hint()));
    check('moving an eligible key activates this computer', (await ed(() => window.__app.info.pro)).pro === true);
    for (const section of ['ai', 'addons']) {
      if (section === 'ai') {
        await unlock.waitFor();
        check('activation plays the seal and staggered row unlock', await animation('.pro-logo') === 'pro-seal' &&
          await animation('.pro-feature >> nth=0') === 'pro-lit' &&
          await animation('.pro-lock >> nth=0') === 'pro-unlock' &&
          await unlock.locator('.pro-lock').first().evaluate((el) => getComputedStyle(el).animationDelay) !==
            await unlock.locator('.pro-lock').last().evaluate((el) => getComputedStyle(el).animationDelay));
        await win.keyboard.press('Escape');
        check('Escape dismisses the unlock animation', !await unlock.isVisible());
        check('dismissing the unlock animation returns focus to Settings',
          await settings.evaluate((el) => el.contains(document.activeElement)));
        await proTab.click();
        check('the section of an active Pro names the licensee and offers nothing to buy',
          await proPage.getByText('Pro is active', { exact: true }).isVisible() &&
          !!(await proPage.locator('.pro-licensee').textContent()).trim() &&
          await proPage.locator('.pro-feature .pro-column .pro-yes').count() === PRO_FEATURES.length &&
          await proPage.getByRole('button', { name: 'Get StudyNotes Pro' }).count() === 0);
        await win.emulateMedia({ reducedMotion: 'reduce' });
        await proPage.getByRole('button', { name: 'Play the unlock animation' }).click();
        check('the unlock animation can be played again, in full even with less motion', await animation('.pro-logo') === 'pro-seal');
        await win.keyboard.press('Escape');
        await win.emulateMedia({ reducedMotion: 'no-preference' });
      }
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
    check('with Pro the transcription IPC accepts audio', /^fake transcript/.test(await transcribe()));
    await barMic.click();
    const recording = bar.getByRole('button', { name: 'Spoken note', pressed: true });
    const started = await recording.waitFor({ timeout: 5000 }).then(() => true, () => false);
    check('activating Pro unlocks the mic in the already-open study bar', started);
    await ed(() => window.__app.showSettings('about'));
    await field.fill('');
    await activate.click();
    await win.getByText('Without a key: the free features.', { exact: true }).waitFor();
    check('removing Pro stops the study-bar recording', started && await recording.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true, () => false));
    check('removing Pro relocks the transcription IPC', /part of StudyNotes Pro/.test(await transcribe()));
    await bar.getByRole('button', { name: 'Stop without filing' }).click();
    await settings.locator('.settings-tab[data-key=addons]').click();
    await settings.locator('.addon', { hasText: 'Speech to text' }).click();
    const rowOf = (id) => settings.locator(`.sp-model[data-model="${id}"]`);
    const ids = ['handy-computer/parakeet-ultra-gguf', 'handy-computer/parakeet-tdt-0.6b-v3-gguf'];
    const deletes = ids.map((id) => rowOf(id).getByRole('button', { name: 'Delete', exact: true }));
    const canDelete = (await Promise.all(deletes.map((control) => control.waitFor({ timeout: 5000 }).then(() => true, () => false)))).every(Boolean);
    check('the locked add-on keeps the model deletion controls', canDelete);
    if (canDelete) {
      for (const del of deletes) { await del.click(); await del.waitFor({ state: 'hidden' }); }
      check('both models are removed', await ed(async (want) => {
        const { models } = await window.api.speechModels();
        return want.every((id) => models.find((m) => m.id === id)?.state === 'downloadable');
      }, ids));
    }
    check('without Pro the model download IPC is locked', /part of StudyNotes Pro/.test(
      await ed(() => window.api.speechDownload('handy-computer/parakeet-ultra-gguf', 'e2e').catch((err) => err.message))));
    await settings.locator('.settings-tab[data-key=about]').click();
    await field.fill(key);
    response = 'ok';
    await activate.click();
    await activated.waitFor();
    await app.close();
    // Both the original key and the signed local token survive a restart.
    response = 'offline';
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.waitForFunction(() => document.querySelector('.library'));
    check('Pro stays on after an offline restart', (await ed(() => window.__app.info.pro)).pro === true);
    const unlockFor = (page) => page.getByRole('dialog', { name: 'Pro is unlocked', exact: true });
    check('an activated key does not replay the unlock on restart', !await unlockFor(win).isVisible());
    await app.close();
    const expireRevocationCheck = () => {
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config.lastLicenceCheck = 0;
      fs.writeFileSync(configFile, JSON.stringify(config));
    };
    expireRevocationCheck();
    revocations = { version: 1, revoked: [], superseded: [] };
    response = 'ok';
    ({ app, win, ed } = await launch({ tmp, env }));
    let updated = false;
    for (let attempt = 0; attempt < 50 && !updated; attempt++) {
      await delay(100);
      updated = JSON.parse(fs.readFileSync(configFile, 'utf8')).licenceRevocations?.version === 1;
    }
    check('a completed daily check without revocation keeps Pro on without showing the unlock',
      updated && (await ed(() => window.__app.info.pro)).pro && !await unlockFor(win).isVisible());
    await app.close();
    expireRevocationCheck();
    revocations = { version: 2, revoked: [keyId(key)], superseded: [] };
    response = 'ok';
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.waitForFunction(() => window.__app.info.pro.reason === 'revoked');
    check('the agreed daily check revokes the active token in the running app', requests.includes('/v1/licence/revoked'));
    await app.close();
    response = 'offline';
    ({ app, win, ed } = await launch({ tmp, env }));
    check('the last known revocation still applies offline', (await ed(() => window.__app.info.pro)).reason === 'revoked');
    await ed(() => {
      window.__testApi.stub('cloud:info', () => ({ account: { email: 'demo@example.com' } }));
      window.__testApi.stub('licence:restore', () => ({ state: { pro: true, reason: 'key', accountBound: true, name: 'Example licensee' } }));
      window.__app.showSettings('about');
    });
    await win.getByRole('button', { name: 'Restore Pro with Google', exact: true }).click();
    const restoredUnlock = unlockFor(win);
    await restoredUnlock.waitFor();
    check('a successful Google restore shows the unlock', await restoredUnlock.isVisible());
    check('Google status names the licensee without a device release action',
      /Google account.*Example licensee/.test(await win.locator('.pro-status').textContent()) &&
      !await win.getByRole('button', { name: 'Remove Pro from this computer' }).isVisible());
    await win.keyboard.press('Escape');
    await restoredUnlock.waitFor({ state: 'hidden' });
    check('dismissing the restored unlock keeps focus in Settings', await win.getByRole('dialog', { name: 'Settings' })
      .evaluate((el) => el.contains(document.activeElement)));
    await app.close();
    // Unrevoking on the server unlocks Pro on explicit activation even within the 24h cache window.
    revocations = { version: 3, revoked: [], superseded: [] };
    response = 'ok';
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.waitForFunction(() => document.querySelector('.library'));
    check('stale local revocation stays active until explicit activation refreshes it',
      (await ed(() => window.__app.info.pro)).reason === 'revoked');
    await ed(() => window.__app.showSettings('about'));
    await win.getByRole('button', { name: 'Activate', exact: true }).click();
    await win.getByText('Activated on this computer', { exact: true }).waitFor();
    check('explicit activation force-refreshes a stale revocation snapshot after unrevoke',
      (await ed(() => window.__app.info.pro)).pro === true);
    await unlockFor(win).waitFor();
    await win.keyboard.press('Escape');
    const removePro = async () => {
      await win.getByRole('button', { name: 'Remove Pro from this computer', exact: true }).click();
      await win.getByRole('button', { name: 'Remove Pro', exact: true }).click();
    };
    response = 'offline';
    await removePro();
    await win.getByText(/Could not remove Pro/).waitFor();
    check('offline release keeps the key and activation', await ed(async () => (await window.api.info()).pro.pro) &&
      await win.getByLabel('StudyNotes Pro key').inputValue() === key);
    response = 'ok';
    await removePro();
    await win.getByText('Without a key: the free features.', { exact: true }).waitFor();
    check('confirmed release clears the local key and token', requests.includes('/v1/licence/release') &&
      !JSON.parse(fs.readFileSync(configFile, 'utf8')).settings.proActivation &&
      !await win.getByLabel('StudyNotes Pro key').inputValue());
    offer = true;
    const begin = async () => {
      await win.locator('.settings-tab[data-key=pro]').click();
      await win.locator('.pro-page').getByRole('button', { name: 'Get StudyNotes Pro' }).click();
      await win.getByText(/12.34 EUR/).waitFor();
      await win.getByRole('button', { name: 'Open checkout' }).press('Enter');
      await win.getByText('Waiting for payment…').waitFor();
    };
    await begin();
    await win.getByRole('button', { name: 'Stop waiting', exact: true }).click();
    await win.getByRole('dialog', { name: 'Stop waiting?' }).getByRole('button', { name: 'Stop waiting' }).click();
    await win.getByText('Waiting for payment…').waitFor({ state: 'hidden' });
    check('cancel clears the pending purchase', !await ed(async () => (await window.api.info()).purchasePending));
    purchase = null;
    await begin();
    const pending = JSON.parse(fs.readFileSync(configFile, 'utf8')).settings.proPurchase;
    const checkout = new URL(fs.readFileSync(path.join(tmp, 'u', 'test-checkout.txt'), 'utf8'));
    check('checkout gets a digest, the private reference stays in the main process',
      checkout.searchParams.get('purchase') === purchaseId(pending.reference, pending.device) &&
      !checkout.href.includes(pending.reference) && !await ed(async () => (await window.api.info()).settings.proPurchase));
    await app.close();
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.getByText('Waiting for payment…').waitFor();
    check('restart resumes the pending purchase', await ed(async () => (await window.api.info()).purchasePending));
    paid = true;
    await unlockFor(win).waitFor({ timeout: 10000 });
    check('paid claim uses the original device, saves the key and plays the unlock',
      purchase === purchaseId(pending.reference, pending.device) &&
      await ed(async k => { const i = await window.api.info(); return i.pro.pro && !i.purchasePending && i.settings.proKey === k; }, bought));
    await win.keyboard.press('Escape');
    const receipt = win.getByRole('dialog', { name: 'StudyNotes Pro key' });
    await receipt.getByText(/Keep this key/).waitFor();
    await ed(() => window.__testApi.stub('clip:text', text => { window.__copied = text; }));
    await receipt.getByRole('button', { name: 'Copy' }).click();
    check('the receipt copies the signed key', await ed(() => window.__copied) === bought);
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    // a test build: everything open without a key
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-pro-'));
    ({ app, win, ed } = await launch({ tmp, env: { ...env, STUDYNOTES_PRO_VERSION: '1.9.0-beta.6' } }));
    await win.waitForFunction(() => document.querySelector('.library'));
    const p = await ed(() => window.__app.info.pro);
    check('a test build (1.9.0-beta.6) opens everything without a key', p.pro === true && p.reason === 'test build', JSON.stringify(p));
    check('a test build can transcribe without a key', /^fake transcript/.test(await transcribe()));

    const reducedUnlock = win.getByRole('dialog', { name: 'Pro is unlocked', exact: true });
    check('an already-active licence does not play the unlock animation on startup', !await reducedUnlock.isVisible());
    await win.emulateMedia({ reducedMotion: 'reduce' });
    // Exercise the same renderer notifications in a test build, without changing its saved licence.
    await app.evaluate(({ BrowserWindow }, active) => {
      const { webContents } = BrowserWindow.getAllWindows()[0];
      webContents.send('licence:changed', { pro: false, reason: 'no key' });
      webContents.send('licence:changed', active);
    }, p);
    await reducedUnlock.waitFor();
    const start = reducedUnlock.getByRole('button', { name: 'Start using Pro' });
    check('reduced motion presents the final unlock state with nothing but a soft fade',
      await start.isVisible() && await reducedUnlock.locator('.pro-lock:visible').count() === 0 &&
      await reducedUnlock.locator('.pro-check:visible').count() === PRO_FEATURES.length &&
      await reducedUnlock.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => ['fade', 'pro-fade'].includes(a.animationName))));
    await start.click();
    check('Start using Pro dismisses the unlock window', !await reducedUnlock.isVisible());
  } finally {
    await app.close().catch(() => {});
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
