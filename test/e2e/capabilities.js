// Capabilities test:
// 1. Desktop defaults (positive controls): stroke selection shows handwriting
//    controls, Live Ink shortcut works and appears in Settings, and expected
//    start-up/close IPCs are recorded.
// 2. All capabilities off (STUDYNOTES_NO_CAPABILITIES=1): app starts cleanly,
//    hides unavailable features (including Live Ink shortcut row and key
//    passthrough), opens a notebook & settings, and invokes zero disabled IPCs
//    from start-up through close.
// 3. Privacy (inkEngine: 'windows' with windowsInk: false): neither selection
//    "Copy as text / To text" nor Live Ink silently falls back to Google
//    (inkGoogle / ocrGoogle), and the user sees the unavailable-engine note.
// usage: node test/e2e/capabilities.js
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');
const { at } = require('./harness/page');

const EXPECTED_KEYS = [
  'fillSign',
  'externalPdf',
  'send',
  'windowsInk',
  'inkToText',
  'bgRemove',
  'googleOcr',
  'driveSync',
  'backups',
  'chooseLibraryFolder',
];

// IPC channels (from src/main/preload.js) belonging to capability-gated features.
const DISABLED_IPC_CHANNELS = [
  'ink:recognize',
  'ink:recognizers',
  'ink:recognizeLive',
  'ink:google',
  'ocr:google',
  'image:removeBackground',
  'cloud:info',
  'cloud:configure',
  'cloud:signIn',
  'cloud:signOut',
  'cloud:sync',
  'cloud:openNotebooks',
  'backup:snapshotNow',
  'backup:list',
  'backup:restore',
  'backup:openFolder',
  'lib:exportBackup',
  'lib:importBackup',
  'ext:pending',
  'ext:open',
  'ext:path',
  'ext:write',
  'ext:writeAll',
  'ext:pickFill',
  'form:fields',
  'sig:list',
  'sig:save',
  'sig:remove',
  'lib:send',
  'app:chooseLibrary',
  'app:showLibraryFolder',
];

const NO_WIN_INK_NOTE = 'Windows handwriting recognition is not available here – choose Google in Settings → Add-ons → Handwriting to text';

function readIpcLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
}

async function drawAndSelectStroke(win, ed) {
  await ed(() => { window.__app.settings.mouseDraws = true; });
  await win.keyboard.press('p');
  const [x0, y0] = await at(ed, 120, 180);
  await win.mouse.move(x0, y0);
  await win.mouse.down();
  for (let i = 1; i <= 10; i++) {
    const [x, y] = await at(ed, 120 + i * 12, 180 + (i % 2) * 10);
    await win.mouse.move(x, y);
  }
  await win.mouse.up();
  await win.waitForTimeout(200);
  const selState = await ed(() => {
    const e = window.__app.active;
    const p = e.pages[0];
    const d = e.pageData(p.id);
    e.setTool('select');
    e.tools.select(0, p.id, new Set(d.strokes.map((s) => s.id)), new Set());
    return {
      strokes: d.strokes.length,
      selected: e.tools.sel ? e.tools.sel.strokeIds.size : 0,
      hasToolbar: !!document.querySelector('.sel-toolbar'),
    };
  });
  await win.waitForTimeout(200);
  return selState;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-caps-'));
  const onLog = path.join(tmp, 'ipc-on.log');
  const offLog = path.join(tmp, 'ipc-off.log');

  // ---------- 1. Desktop defaults (positive controls) ----------
  let { app, win, ed } = await launch({
    tmp: path.join(tmp, 'on'),
    env: { STUDYNOTES_IPC_LOG: onLog },
  });
  await win.waitForFunction(() => document.querySelector('.library'), null, { timeout: 30000 });
  const deskCaps = await ed(() => window.__app.info.capabilities);
  const expectWinInk = process.platform === 'win32';
  check(
    'on: info.capabilities enables desktop features and sets windowsInk from platform',
    !!deskCaps && EXPECTED_KEYS.every((k) => deskCaps[k] === (k === 'windowsInk' ? expectWinInk : true)),
    JSON.stringify(deskCaps)
  );
  const deskLibUi = await win.evaluate(() => ({
    fillSign: [...document.querySelectorAll('.lib-actions button')].some((b) => /Fill & sign/i.test(b.textContent || '')),
    cloudBtn: !!document.querySelector('.cloud-btn'),
  }));
  check('on: library shows Fill & sign and Google Drive sync', deskLibUi.fillSign && deskLibUi.cloudBtn, JSON.stringify(deskLibUi));

  await ed(async () => {
    const r = await window.api.createNotebook('', { title: 'CapOn', paper: 'lined', pageCount: 1 });
    await window.__app.openNotebook(r);
  });
  await win.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0);
  await win.waitForTimeout(300);

  const onSel = await drawAndSelectStroke(win, ed);
  check('on: stroke is drawn and really selected', onSel.strokes === 1 && onSel.selected === 1 && onSel.hasToolbar, JSON.stringify(onSel));
  const assetUrlParity = await ed(() => window.__app.active.assetUrl('assets/%61bc.png'));
  check('on: editor.assetUrl preserves %61 without double-encoding', /\/assets\/%61bc\.png$/.test(assetUrlParity), assetUrlParity);
  const onSelTexts = await win.locator('.sel-toolbar button, .sel-toolbar .chip').allTextContents();
  check(
    'on: stroke selection shows Copy as text and To text (positive control)',
    onSelTexts.some((t) => /Copy as text/i.test(t)) && onSelTexts.some((t) => /^To text$/i.test(t.trim())),
    JSON.stringify(onSelTexts)
  );

  // Positive control: Live Ink shortcut row exists in Settings and Ctrl+Space is handled
  await ed(() => window.__app.showSettings('shortcuts'));
  await win.waitForTimeout(250);
  const onShortcutRows = await win.locator('.shortcuts tr td:first-child').allTextContents();
  check(
    'on: Settings shows Handwriting becomes text shortcut row',
    onShortcutRows.some((t) => /Handwriting becomes text/i.test(t)),
    JSON.stringify(onShortcutRows)
  );
  await win.locator('.modal-actions .btn').first().click();
  await win.waitForTimeout(150);

  await ed(() => {
    window.__ctrlSpaceOn = null;
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.code === 'Space' || e.key === ' ')) window.__ctrlSpaceOn = e.defaultPrevented;
    });
  });
  await win.keyboard.press('Control+Space');
  await win.waitForTimeout(150);
  const onKeyRes = await ed(() => ({ prevented: window.__ctrlSpaceOn, liveInk: !!window.__app.settings.liveInk }));
  check('on: Ctrl+Space toggles Live Ink and handles the key', onKeyRes.prevented === true && onKeyRes.liveInk === true, JSON.stringify(onKeyRes));
  await win.keyboard.press('Control+Space');

  await app.close();
  const onIpc = readIpcLog(onLog);
  check(
    'on: IPC log captures start-up and close calls (positive control)',
    onIpc.includes('app:info') && onIpc.includes('ext:pending') && onIpc.includes('ext:writeAll') && onIpc.includes('backup:snapshotNow') && onIpc.includes('cloud:info') && onIpc.includes('app:close-ready'),
    JSON.stringify([...new Set(onIpc)])
  );

  // ---------- 2. All capabilities off ----------
  ({ app, win, ed } = await launch({
    tmp: path.join(tmp, 'off'),
    env: { STUDYNOTES_NO_CAPABILITIES: '1', STUDYNOTES_IPC_LOG: offLog },
  }));
  await win.waitForFunction(() => document.querySelector('.library'), null, { timeout: 30000 });

  const offCaps = await ed(() => window.__app.info.capabilities);
  check(
    'off: info.capabilities has all 10 keys set to false',
    !!offCaps && EXPECTED_KEYS.every((k) => offCaps[k] === false),
    JSON.stringify(offCaps)
  );

  // Library UI hides Fill & sign and Google Drive sync button
  const libUi = await win.evaluate(() => ({
    fillSign: [...document.querySelectorAll('.lib-actions button')].some((b) => /Fill & sign/i.test(b.textContent || '')),
    cloudBtn: !!document.querySelector('.cloud-btn'),
  }));
  check('off: library hides Fill & sign and Google Drive sync', !libUi.fillSign && !libUi.cloudBtn, JSON.stringify(libUi));

  // Create and open a notebook
  const rel = await ed(async () => {
    const r = await window.api.createNotebook('', { title: 'CapTest', paper: 'lined', pageCount: 1 });
    await window.__app.openNotebook(r);
    return r;
  });
  await win.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0);
  await win.waitForTimeout(300);

  const opened = await ed(() => ({ pages: window.__app.active.pages.length, rel: window.__app.active.rel }));
  check('off: notebook opens cleanly', opened.pages === 1 && opened.rel === rel, JSON.stringify(opened));

  // Editor toolbar hides Send button
  const hasSendBtn = await win.evaluate(() => [...document.querySelectorAll('.topbar button')].some((b) => /Send by e-mail/i.test(b.title || b.getAttribute('aria-label') || '')));
  check('off: editor toolbar hides Send button', !hasSendBtn);

  // Draw a stroke and select it: assert selection really worked, then assert handwriting buttons are hidden
  const offSel = await drawAndSelectStroke(win, ed);
  check('off: stroke is drawn and really selected', offSel.strokes === 1 && offSel.selected === 1 && offSel.hasToolbar, JSON.stringify(offSel));
  const selTexts = await win.locator('.sel-toolbar button, .sel-toolbar .chip').allTextContents();
  const selBtnCount = await win.locator('.sel-toolbar button').count();
  check(
    'off: stroke selection toolbar renders without Copy as text or To text',
    selBtnCount > 0 && !selTexts.some((t) => /Copy as text|To text/i.test(t)),
    JSON.stringify({ selBtnCount, selTexts })
  );

  // Ctrl+Space must pass through without being swallowed when inkToText is off
  await ed(() => {
    window.__ctrlSpaceOff = null;
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.code === 'Space' || e.key === ' ')) window.__ctrlSpaceOff = e.defaultPrevented;
    });
  });
  await win.keyboard.press('Control+Space');
  await win.waitForTimeout(150);
  const offKeyRes = await ed(() => ({ prevented: window.__ctrlSpaceOff, liveInk: !!window.__app.settings.liveInk }));
  check('off: Ctrl+Space passes through when inkToText is off', offKeyRes.prevented === false && offKeyRes.liveInk === false, JSON.stringify(offKeyRes));

  // More menu hides Handwriting becomes text
  await win.locator('.editor').getByRole('button', { name: 'More', exact: true }).click();
  await win.waitForTimeout(150);
  const moreItems = await win.locator('.menu .menu-item').allTextContents();
  check('off: More menu hides Handwriting becomes text', !moreItems.some((t) => /Handwriting becomes text/i.test(t)), JSON.stringify(moreItems));
  await win.keyboard.press('Escape');

  // Insert menu hides Signature
  await win.locator('.topbar button[title*="Insert picture, table"]').click();
  await win.waitForTimeout(150);
  const insertItems = await win.locator('.menu .menu-item').allTextContents();
  check('off: Insert menu hides Signature', !insertItems.some((t) => /Signature/i.test(t)), JSON.stringify(insertItems));
  await win.keyboard.press('Escape');

  // Settings opens cleanly and omits Google Drive, Library & backups, Live Ink shortcut row, and Handwriting to text
  await ed(() => window.__app.showSettings('shortcuts'));
  await win.waitForTimeout(250);
  const settingsTabs = await win.locator('.settings-tab').allTextContents();
  check(
    'off: Settings hides Google Drive and Library & backups tabs',
    !settingsTabs.some((t) => /Google Drive|Library & backups/i.test(t)),
    JSON.stringify(settingsTabs)
  );
  const offShortcutRows = await win.locator('.shortcuts tr td:first-child').allTextContents();
  check(
    'off: Settings hides Handwriting becomes text shortcut row',
    offShortcutRows.length > 0 && !offShortcutRows.some((t) => /Handwriting becomes text/i.test(t)),
    JSON.stringify(offShortcutRows)
  );
  await win.locator('.settings-tab[data-key=addons]').click();
  await win.waitForTimeout(200);
  const builtinCards = await win.locator('.addon .addon-title b').allTextContents();
  check(
    'off: Add-ons hides Handwriting to text',
    !builtinCards.some((t) => /Handwriting to text/i.test(t)),
    JSON.stringify(builtinCards)
  );
  await win.locator('.modal-actions .btn').first().click();

  // Back to library: notebook context menu hides Restore from backup
  await ed(() => window.__app.showLibrary());
  await win.waitForTimeout(250);
  await win.locator('.nb-card .card-more').first().click();
  await win.waitForTimeout(150);
  const nbMenuItems = await win.locator('.menu .menu-item').allTextContents();
  check('off: notebook menu hides Restore from backup', !nbMenuItems.some((t) => /Restore from backup/i.test(t)), JSON.stringify(nbMenuItems));
  await win.keyboard.press('Escape');

  const rendererOffCalls = await ed(() => window.__testApi.calls());
  const badRendererCalls = rendererOffCalls.filter((ch) => DISABLED_IPC_CHANNELS.includes(ch));
  check('off: renderer called zero disabled-feature window.api methods before close', badRendererCalls.length === 0, JSON.stringify(badRendererCalls));

  await app.close();
  const offIpc = readIpcLog(offLog);
  const badOffIpc = offIpc.filter((ch) => DISABLED_IPC_CHANNELS.includes(ch));
  check(
    'off: start-up and close ran cleanly with zero disabled-feature IPC calls',
    offIpc.includes('app:info') && offIpc.includes('app:close-ack') && offIpc.includes('app:close-ready') && badOffIpc.length === 0,
    JSON.stringify({ seen: [...new Set(offIpc)], bad: badOffIpc })
  );

  // ---------- 3. Privacy: inkEngine 'windows' with windowsInk false must never call Google ----------
  ({ app, win, ed } = await launch({
    tmp: path.join(tmp, 'privacy'),
    env: { STUDYNOTES_NO_WINDOWS_INK: '1' },
  }));
  await win.waitForFunction(() => document.querySelector('.library'), null, { timeout: 30000 });

  const privCaps = await ed(() => window.__app.info.capabilities);
  check(
    'privacy: inkToText is on while windowsInk is off',
    privCaps && privCaps.inkToText === true && privCaps.windowsInk === false,
    JSON.stringify(privCaps)
  );

  await ed(async () => {
    window.__inkCalls = [];
    window.__testApi.stub('ink:google', () => { window.__inkCalls.push('inkGoogle'); return { text: 'stub-google' }; });
    window.__testApi.stub('ocr:google', () => { window.__inkCalls.push('ocrGoogle'); return ['stub-ocr']; });
    window.__testApi.stub('ink:recognize', () => { window.__inkCalls.push('inkRecognize'); return { text: 'stub-win' }; });
    window.__testApi.stub('ink:recognizeLive', () => { window.__inkCalls.push('inkRecognizeLive'); return { text: 'stub-win-live' }; });
    window.__app.settings.inkEngine = 'windows';
    window.__app.settings.mouseDraws = true;
    const r = await window.api.createNotebook('', { title: 'InkPrivacy', paper: 'lined', pageCount: 1 });
    await window.__app.openNotebook(r);
  });
  await win.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0);
  await win.waitForTimeout(300);

  const privSel = await drawAndSelectStroke(win, ed);
  check('privacy: stroke drawn and selected', privSel.strokes === 1 && privSel.selected === 1, JSON.stringify(privSel));

  // Selection "Copy as text" and "To text" must NOT call Google or Windows recognizer
  await ed(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); window.__inkCalls = []; });
  await win.locator('.sel-toolbar button, .sel-toolbar .chip', { hasText: 'Copy as text' }).click();
  await win.waitForTimeout(250);
  const copyRes = await ed(() => ({
    calls: window.__inkCalls.slice(),
    toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
  }));
  check(
    'privacy: Copy as text with inkEngine=windows & windowsInk=false never calls Google and shows notice',
    copyRes.calls.length === 0 && copyRes.toasts.some((t) => t.includes(NO_WIN_INK_NOTE)),
    JSON.stringify(copyRes)
  );

  await ed(() => { document.querySelectorAll('.toast').forEach((t) => t.remove()); window.__inkCalls = []; });
  await win.locator('.sel-toolbar button, .sel-toolbar .chip', { hasText: /^To text$/ }).click();
  await win.waitForTimeout(250);
  const convRes = await ed(() => ({
    calls: window.__inkCalls.slice(),
    toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
    strokes: window.__app.active.pageData(window.__app.active.pages[0].id).strokes.length,
  }));
  check(
    'privacy: To text with inkEngine=windows & windowsInk=false never calls Google, keeps ink, and shows notice',
    convRes.calls.length === 0 && convRes.strokes === 1 && convRes.toasts.some((t) => t.includes(NO_WIN_INK_NOTE)),
    JSON.stringify(convRes)
  );

  // Live Ink toggle() with inkEngine='windows' & windowsInk=false must refuse and show notice
  const toggleRes = await ed(() => {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    window.__inkCalls = [];
    window.__app.settings.liveInk = false;
    window.__app.settings.inkEngine = 'windows';
    window.__app.active.liveInk.toggle();
    return {
      liveInk: !!window.__app.settings.liveInk,
      calls: window.__inkCalls.slice(),
      toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
    };
  });
  check(
    'privacy: toggling Live Ink with inkEngine=windows & windowsInk=false stays off and shows notice',
    toggleRes.liveInk === false && toggleRes.calls.length === 0 && toggleRes.toasts.some((t) => t.includes(NO_WIN_INK_NOTE)),
    JSON.stringify(toggleRes)
  );

  // Live Ink with carried-over settings (liveInk=true, inkEngine='windows') and preceding text must NOT send anything
  await ed(() => {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    window.__inkCalls = [];
    const e = window.__app.active;
    e.tools.clearSelection(true);
    const p = e.pages[0];
    const before = e.pageData(p.id);
    const box = { id: 'ctx-1', x: 70, y: 40, w: 300, fs: 15, c: '#222', ff: 'carlito', text: 'Private preceding sentence' };
    e.commit(p.id, before, { ...before, texts: before.texts.concat([box]) });
    e.liveInk.targets.set(p.id, box.id);
    window.__app.settings.liveInk = true;
    window.__app.settings.inkEngine = 'windows';
    e.setTool('pen');
  });
  const [lx0, ly0] = await at(ed, 160, 260);
  await win.mouse.move(lx0, ly0);
  await win.mouse.down();
  for (let i = 1; i <= 8; i++) {
    const [x, y] = await at(ed, 160 + i * 12, 260 + (i % 2) * 10);
    await win.mouse.move(x, y);
  }
  await win.mouse.up();
  await win.waitForTimeout(1100);
  const liveRes = await ed(async () => {
    const e = window.__app.active;
    e.liveInk.flush();
    await e.liveInk.busy;
    const d = e.pageData(e.pages[0].id);
    return {
      calls: window.__inkCalls.slice(),
      strokes: d.strokes.length,
      texts: d.texts.map((t) => t.text),
      toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent),
    };
  });
  check(
    'privacy: Live Ink with inkEngine=windows & windowsInk=false never calls Google, keeps ink, and shows notice',
    liveRes.calls.length === 0 && liveRes.strokes === 2 && liveRes.texts.every((t) => !/stub-google/.test(t)) && liveRes.toasts.some((t) => t.includes(NO_WIN_INK_NOTE)),
    JSON.stringify(liveRes)
  );

  // Positive control: once user chooses Google, stubbed inkGoogle IS called
  const googleCtrl = await ed(async () => {
    window.__inkCalls = [];
    window.__app.settings.inkEngine = 'google';
    const e = window.__app.active;
    const p = e.pages[0];
    const d = e.pageData(p.id);
    e.setTool('select');
    e.tools.select(0, p.id, new Set([d.strokes[0].id]), new Set());
    await e.handwritingToText('copy');
    return window.__inkCalls.slice();
  });
  check('privacy: choosing Google calls stubbed inkGoogle (positive control)', googleCtrl.includes('inkGoogle'), JSON.stringify(googleCtrl));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
