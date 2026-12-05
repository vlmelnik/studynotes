// Capabilities test: with every capability off (STUDYNOTES_NO_CAPABILITIES=1),
// the app starts cleanly, hides unavailable features, opens a notebook, opens
// settings and produces zero page/console errors. Also verifies desktop reports
// its expected capabilities.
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

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-caps-'));

  // ---------- 1. All capabilities off ----------
  let { app, win, ed } = await launch({ tmp, env: { STUDYNOTES_NO_CAPABILITIES: '1' } });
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

  // Draw a stroke and select it: selection toolbar hides handwriting-to-text buttons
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
  await ed(() => {
    const e = window.__app.active;
    const p = e.pages[0];
    const d = e.pageData(p.id);
    e.setTool('select');
    e.tools.select(0, p.id, new Set(d.strokes.map((s) => s.id)), new Set());
  });
  await win.waitForTimeout(200);
  const selTexts = await win.locator('.sel-toolbar button, .sel-toolbar .chip').allTextContents();
  check(
    'off: stroke selection hides Copy as text and To text',
    !selTexts.some((t) => /Copy as text|To text/i.test(t)),
    JSON.stringify(selTexts)
  );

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

  // Settings opens cleanly and omits Google Drive, Library & backups, and Handwriting to text
  await ed(() => window.__app.showSettings());
  await win.waitForTimeout(250);
  const settingsTabs = await win.locator('.settings-tab').allTextContents();
  check(
    'off: Settings hides Google Drive and Library & backups tabs',
    !settingsTabs.some((t) => /Google Drive|Library & backups/i.test(t)),
    JSON.stringify(settingsTabs)
  );
  await win.locator('.settings-tab', { hasText: 'Built in' }).click();
  await win.waitForTimeout(200);
  const builtinCards = await win.locator('.addon .addon-title b').allTextContents();
  check(
    'off: Built in hides Handwriting to text',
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

  await app.close();

  // ---------- 2. Desktop defaults ----------
  ({ app, win, ed } = await launch({ tmp }));
  await win.waitForFunction(() => document.querySelector('.library'), null, { timeout: 30000 });
  const deskCaps = await ed(() => window.__app.info.capabilities);
  const expectWinInk = process.platform === 'win32';
  check(
    'desktop: info.capabilities enables desktop features and sets windowsInk from platform',
    !!deskCaps && EXPECTED_KEYS.every((k) => deskCaps[k] === (k === 'windowsInk' ? expectWinInk : true)),
    JSON.stringify(deskCaps)
  );
  const deskLibUi = await win.evaluate(() => ({
    fillSign: [...document.querySelectorAll('.lib-actions button')].some((b) => /Fill & sign/i.test(b.textContent || '')),
    cloudBtn: !!document.querySelector('.cloud-btn'),
  }));
  check('desktop: Fill & sign and Google Drive sync stay visible', deskLibUi.fillSign && deskLibUi.cloudBtn, JSON.stringify(deskLibUi));

  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
