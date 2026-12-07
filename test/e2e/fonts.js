// Text bar: a hover size dropdown, a dark font
// list below the bar with search and groups, and the user's own fonts – shown
// on screen and embedded in the PDF export.
// usage: node test/e2e/fonts.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-fonts-'));
  // an own font: a bundled file under another name in the library's .fonts folder
  fs.mkdirSync(path.join(tmp, 'Library', '.fonts'), { recursive: true });
  fs.copyFileSync(path.join(root, 'assets', 'fonts', 'Caveat-Regular.ttf'), path.join(tmp, 'Library', '.fonts', 'Lecture Hand.ttf'));
  const { app, win, ed } = await launch({ tmp });
  try {
    win.setDefaultTimeout(12000);
    await win.waitForFunction(() => document.querySelector('.library'));
    const rel = await ed(async () => { const r = await window.api.createNotebook('', { title: 'Fonts', paper: 'blank', pageCount: 1 }); await window.__app.openNotebook(r); return r; });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    const id = await ed(async () => { const e = window.__app.active; await e.pasteData({ text: 'Unique words for the export', html: '', files: [] }); return e.pageData(e.pages[0].id).texts.at(-1).id; });
    const box = win.locator(`.textbox[data-id="${id}"]`);
    await win.getByRole('button', { name: 'Text (T)', exact: true }).click();
    await box.click({ position: { x: 6, y: 6 } });
    await win.locator('.text-bar').waitFor();
    const fsOf = () => ed((tid) => { const e = window.__app.active; return e.pageData(e.pages[0].id).texts.find((t) => t.id === tid); }, id);

    // the size dropdown
    const fs0 = (await fsOf()).fs;
    await win.locator('.text-bar .tb-size').hover();
    const sizes = win.locator('.size-list .menu-item');
    const next = (await sizes.allTextContents()).map(Number).find((n) => n > fs0);
    await win.locator('.size-list').getByRole('menuitem', { name: String(next), exact: true }).click();
    const fs1 = (await fsOf()).fs;
    check('text size applies the chosen common size', fs1 === next && fs1 > fs0, `${fs0} → ${fs1}`);

    // the font list: below the bar, dark, groups, search, own fonts
    await win.locator('.text-bar .tb-font').click();
    const menu = win.locator('.menu.font-menu');
    await menu.waitFor();
    const geo = await ed(() => { const a = document.querySelector('.text-bar').getBoundingClientRect(); const m = document.querySelector('.menu.font-menu').getBoundingClientRect(); return { below: m.top >= a.bottom - 1 || m.bottom <= a.top + 1, dark: document.querySelector('.menu.font-menu').classList.contains('dark-menu'), bar: [a.top, a.bottom], menu: [m.top, m.bottom] }; });
    check('the font list opens off the bar (not over it) and is dark like the bar', geo.below && geo.dark, JSON.stringify(geo));
    const headers = await menu.locator('.menu-header').allTextContents();
    check('the font list has groups incl. "My fonts" with the own font', headers.includes('My fonts') && await menu.locator('.menu-item', { hasText: 'Lecture Hand' }).count() === 1, headers.join(','));
    await menu.locator('.menu-search').fill('lecture');
    const visible = await menu.locator('.menu-item:visible').allTextContents();
    check('search filters the list (the add / folder items stay)', visible.some((t) => t.includes('Lecture Hand')) && !visible.some((t) => t.includes('Garamond')), visible.join('|'));
    await menu.locator('.menu-item', { hasText: 'Lecture Hand' }).click();
    await win.waitForTimeout(300);
    const t = await fsOf();
    const face = await box.evaluate((el) => getComputedStyle(el).fontFamily);
    check('the own font is applied to the text box', /^u-/.test(t.ff || '') && /SN User/.test(face), `${t.ff} / ${face}`);
    const loaded = await ed(() => document.fonts.check('16px "SN User ' + window.__app.active.pageData(window.__app.active.pages[0].id).texts.at(-1).ff + '"'));
    check('the own font file is loaded on screen', loaded);

    // the export embeds it
    await win.keyboard.press('Escape');
    await ed(() => window.__app.active.flush());
    const pdf = path.join(tmp, 'fonts.pdf');
    await ed(([r, f]) => window.api.exportTo(r, null, f), [rel, pdf]);
    let fonts = '';
    try { fonts = require('child_process').execFileSync('pdffonts', [pdf], { encoding: 'utf8' }); } catch (e) { fonts = 'pdffonts: ' + e.message; }
    check('the PDF export embeds the own font (Caveat inside "Lecture Hand")', /Caveat/i.test(fonts), fonts.split(/\r?\n/).filter((l) => /Caveat|pdffonts/i.test(l)).join(' | '));

    // Cyrillic text box: font picker lists Cyrillic fonts first, then cyr:false fonts (incl. georgia) after a separator, still selectable
    const ruId = await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Привет, кириллица для списка шрифтов', html: '', files: [] });
      return e.pageData(e.pages[0].id).texts.at(-1).id;
    });
    await win.locator('.text-bar').waitFor();
    await win.locator('.text-bar .tb-font').click();
    await menu.waitFor();
    const ruOrder = await ed(() => {
      const m = document.querySelector('.menu.font-menu');
      const kids = [...m.children];
      const items = kids.filter((el) => el.classList.contains('menu-item') && el.dataset.value);
      const firstId = items[0]?.dataset.value || '';
      const sepIdx = kids.findIndex((el) => el.classList.contains('menu-sep'));
      const georgiaIdx = kids.findIndex((el) => el.dataset?.value === 'georgia');
      const ptserifIdx = kids.findIndex((el) => el.dataset?.value === 'ptserif');
      const headers = [...m.querySelectorAll('.menu-header')].map((el) => el.textContent.trim());
      return { firstId, sepIdx, georgiaIdx, ptserifIdx, headers };
    });
    check('Russian text box shows a Cyrillic font first and georgia after the separator',
      ruOrder.firstId === 'carlito' && ruOrder.sepIdx > 0 && ruOrder.ptserifIdx < ruOrder.sepIdx && ruOrder.georgiaIdx > ruOrder.sepIdx,
      JSON.stringify(ruOrder));
    await menu.locator('.menu-item[data-value="georgia"]').click();
    await win.waitForTimeout(200);
    const ruFf = await ed((tid) => window.__app.active.pageData(window.__app.active.pages[0].id).texts.find((x) => x.id === tid)?.ff, ruId);
    check('georgia after the separator is still selectable for Russian text', ruFf === 'georgia', String(ruFf));
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
