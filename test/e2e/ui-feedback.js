// Notebook controls and Settings, using a fresh library and synthetic content.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, errors, finish } = require('./harness/report');
const { launch, root } = require('./harness/app');
const { at } = require('./harness/page');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ui-'));
  const { app, win, ed } = await launch({ tmp, viewport: { width: 900, height: 640 }, env: { STUDYNOTES_PRO_LOCKED: '1', STUDYNOTES_PRO_VERSION: '1.9.0' } });
  const shot = async (label) => {
    if (!process.env.UI_FEEDBACK_SHOTS) return;
    const dir = process.env.UI_FEEDBACK_SHOT_DIR || path.join(root, 'test', 'out', 'ui-feedback');
    fs.mkdirSync(dir, { recursive: true });
    await win.screenshot({ path: path.join(dir, `${process.env.UI_FEEDBACK_SHOTS}-${label}.png`), animations: 'disabled' });
  };
  try {
    win.setDefaultTimeout(10000);
    // Keep Settings screenshots independent of which CLIs are installed on the host.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('chat:info');
      ipcMain.handle('chat:info', () => ({ found: false }));
    });
    await ed(async () => {
      const a = window.__app;
      const r = await window.api.createNotebook('', { title: 'Notebook example', paper: 'lined', pageCount: 2 });
      await a.openNotebook(r);
      a.active.settings.recentPens = [{ tool: 'pen', style: 'ball', color: '#1558a3', size: 2 }];
      a.active.setTool('pen');
    });
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size > 0);
    for (const theme of ['light', 'dark']) {
      await ed((t) => window.__app.setTheme(t), theme);
      await shot(`notebook-${theme}`);
      check(`sidebar labels and tooltips fit in ${theme} at minimum window width`, await ed(() => {
        const bar = document.querySelector('.thumb-filter');
        return bar.scrollWidth <= bar.clientWidth && [...bar.children].every((b) => b.title && b.scrollWidth <= b.clientWidth);
      }));
    }

    await win.setViewportSize({ width: 1500, height: 940 });
    const recent = win.locator('.pen-chip').first();
    const other = win.getByRole('button', { name: 'Fountain', exact: true });
    const dash = win.locator('.tool-options .opt-btn.size:not(.active)').first();
    const bg = (target) => target.evaluate((b) => getComputedStyle(b).backgroundColor);
    const resting = await Promise.all([bg(recent), bg(other), bg(dash)]);
    await win.keyboard.down('Alt');
    await recent.hover();
    const chip = await bg(recent);
    await other.hover();
    const pen = await bg(other);
    await dash.hover();
    check('Alt plus pointer movement does not highlight pen controls', chip === resting[0] && pen === resting[1] && await bg(dash) === resting[2]);
    const point = await at(ed, 100, 220);
    const beforePick = await ed(() => {
      const e = window.__app.active;
      const state = [e.el.classList.contains('alt-pick'), e.pageData(e.pages[0].id).strokes.length];
      e.pickColorAt = () => { e.testPicked = true; };
      return state;
    });
    await win.mouse.click(...point);
    check('Alt plus page click still uses the eyedropper without drawing', beforePick[0] && await ed((n) => {
      const e = window.__app.active;
      return e.testPicked && e.pageData(e.pages[0].id).strokes.length === n;
    }, beforePick[1]));
    await win.keyboard.up('Alt');
    const noMenu = await app.evaluate(({ BrowserWindow, Menu }) => !Menu.getApplicationMenu() && !BrowserWindow.getAllWindows()[0].isMenuBarVisible());
    await win.keyboard.press('Alt');
    await win.keyboard.press('ArrowRight');
    await win.keyboard.press('ArrowDown');
    check('Alt and arrow keys leave notebook focus in the renderer', noMenu && await ed(() => document.hasFocus() && !document.activeElement.closest('.tool-options, .topbar')));
    await recent.hover();
    check('pointer highlights return after Alt is released', await bg(recent) !== resting[0]);

    const size = win.locator('.tool-size');
    const sizeMenu = win.locator('.size-list');
    await size.hover();
    await shot('pen-size');
    check('hover opens a dark size menu with a tick below the pen options', await ed(() => {
      const m = document.querySelector('.size-list');
      return m?.classList.contains('dark-menu') && m.querySelector('.mi-tick') &&
        m.getBoundingClientRect().top >= document.querySelector('.tool-options').getBoundingClientRect().bottom;
    }));
    await win.keyboard.press('Escape');
    await win.mouse.move(...point);
    await win.mouse.down();
    const r = await size.boundingBox();
    await win.mouse.move(r.x + 5, r.y + r.height / 2);
    check('a held drawing pointer does not open the size menu', await sizeMenu.count() === 0);
    await win.mouse.up();
    await win.mouse.move(...point);
    await size.focus();
    check('focus opens the size list', await sizeMenu.count() === 1);
    await size.fill('3.7');
    await size.press('Enter');
    check('typing applies a custom pen width', await ed(() => window.__app.toolState.pen.size) === 3.7);
    await size.click();
    check('clicking the size field opens its list', await sizeMenu.count() === 1);
    if (await sizeMenu.count()) {
      await sizeMenu.getByRole('menuitem', { name: '5', exact: true }).click();
      check('clicking the size field and moving into its list applies the chosen preset', await ed(() => window.__app.toolState.pen.size) === 5);
    }

    await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Example text', html: '', files: [] });
    });
    await win.locator('.text-bar .tb-font').waitFor();
    await shot('text-controls');

    await ed(() => window.__app.showSettings('general'));
    await shot('settings-general');
    check('General has no key field and keyboard shortcuts have a tab', await win.getByLabel('StudyNotes Pro key').count() === 0 &&
      await win.locator('.settings-tab[data-key=shortcuts]').count() === 1);
    await win.locator('.settings-tab[data-key=ai]').click();
    await win.getByRole('radio', { name: /Chat in StudyNotes/ }).click();
    await shot('settings-ai');
    const engine = win.getByLabel('Chat with', { exact: true });
    if (await engine.evaluate((el) => el.tagName === 'BUTTON')) {
      await engine.press('Enter');
      await shot('settings-dropdown');
      await win.keyboard.press('ArrowDown');
      await win.keyboard.press('Enter');
      check('arrow keys and Enter save the chat engine', await ed(() => window.__app.settings.ai.engine) === 'codex');
      await engine.press('Enter');
      await win.keyboard.press('g');
      await win.keyboard.press('Enter');
      check('typing a model prefix selects the matching engine', await ed(() => window.__app.settings.ai.engine) === 'agy');
      await engine.press('Enter');
      await win.keyboard.press('Escape');
      check('Escape closes the dropdown and returns focus to its button inside Settings', await engine.evaluate((el) =>
        document.activeElement === el && el.getAttribute('aria-expanded') === 'false'));
      await win.getByLabel('Notes font', { exact: true }).click();
      const search = win.locator('.dark-menu .menu-search');
      await search.fill('caveat');
      await win.keyboard.press('ArrowDown');
      await win.keyboard.press('Enter');
      check('search and keyboard selection save Notes style font', await ed(() => window.__app.settings.notesStyle?.ff) === 'caveat');
    } else {
      check('Chat with uses the shared dropdown', false);
    }
    await win.locator('.settings-tab[data-key=addons]').click();
    await shot('settings-addons');
    check('Add-ons includes both former Built in entries', await win.locator('.addon', { hasText: 'Searchable scans' }).count() === 1 &&
      await win.locator('.addon', { hasText: 'Handwriting to text' }).count() === 1 &&
      await win.locator('.settings-tab[data-key=builtin]').count() === 0);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((err) => { console.error(err); process.exit(2); });
