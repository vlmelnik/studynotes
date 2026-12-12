// Notebook controls and Settings, using a fresh library and synthetic content.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, errors, finish } = require('./harness/report');
const { onDesktop, launch, root } = require('./harness/app');
const { at } = require('./harness/page');

async function sizeFits(input) {
  await input.fill('123');
  const fits = await input.evaluate((field) => {
    const control = field.closest('.size-ctl');
    const fieldBox = field.getBoundingClientRect();
    const chevron = control.querySelector('.size-chevron').getBoundingClientRect();
    const buttons = [...control.querySelectorAll('.size-steppers button')];
    const [up, down] = buttons.map((b) => b.getBoundingClientRect());
    const style = getComputedStyle(field);
    const left = fieldBox.left + parseFloat(style.paddingLeft);
    const right = fieldBox.right - parseFloat(style.paddingRight);
    const center = (left + right) / 2;
    // Number inputs draw their value in native controls. Measure the live value in a DOM box with the same font.
    const value = document.createElement('span');
    Object.assign(value.style, {
      position: 'fixed', visibility: 'hidden', whiteSpace: 'pre', font: style.font,
      fontVariantNumeric: style.fontVariantNumeric, letterSpacing: style.letterSpacing,
    });
    value.textContent = field.value;
    document.body.append(value);
    const valueWidth = value.getBoundingClientRect().width;
    value.remove();
    const glyphsVisible = buttons.every((button) => {
      const glyph = button.querySelector('.size-step-glyph');
      const box = glyph.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return glyph.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        box.width >= 10 && box.height >= 6 && getComputedStyle(glyph).borderBottomStyle === 'solid' &&
        !!hit && button.contains(hit);
    });
    return field.value === '123' && valueWidth > 0 && style.textAlign === 'center' &&
      Math.abs(center - (fieldBox.left + chevron.left) / 2) <= 1 &&
      center - valueWidth / 2 >= left && center + valueWidth / 2 <= right &&
      right <= chevron.left && chevron.right <= up.left && up.right <= fieldBox.right &&
      up.width >= 20 && up.height >= 15 && down.height >= 15 &&
      up.top >= fieldBox.top && up.bottom <= down.top && down.bottom <= fieldBox.bottom && glyphsVisible;
  });
  await input.press('Escape');
  return fits;
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ui-'));
  const { app, win, ed } = await launch({ tmp, viewport: { width: 900, height: 640 }, env: { STUDYNOTES_PRO_LOCKED: '1', STUDYNOTES_PRO_VERSION: '1.9.0-beta.6' } });
  const shot = async (label) => {
    if (!process.env.UI_FEEDBACK_SHOTS) return;
    const dir = process.env.UI_FEEDBACK_SHOT_DIR || path.join(root, 'test', 'out', 'ui-feedback');
    fs.mkdirSync(dir, { recursive: true });
    await win.screenshot({ path: path.join(dir, `${process.env.UI_FEEDBACK_SHOTS}-${label}.png`), animations: 'disabled' });
  };
  try {
    win.setDefaultTimeout(10000);
    // Keep Settings screenshots independent of which CLIs are installed on the host.
    if (onDesktop('CLI discovery stub', 'Electron IPC only')) {
      await app.evaluate(({ ipcMain }) => {
        ipcMain.removeHandler('chat:info');
        ipcMain.handle('chat:info', () => ({ found: false }));
      });
    }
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
      check(`a three-digit pen entry fits beside visible steppers in ${theme} at minimum window width`,
        await sizeFits(win.locator('.tool-size')));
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
    const hoverStyle = (target) => target.evaluate((b) => {
      const { backgroundColor, color } = getComputedStyle(b);
      return backgroundColor + ' ' + color;
    });
    const resting = await Promise.all([bg(recent), bg(other), bg(dash)]);
    const point = await at(ed, 100, 220);
    const checkAltHover = async (selector) => {
      const target = win.locator(selector).first();
      await win.mouse.move(...point);
      const before = await hoverStyle(target);
      await target.hover();
      check(`Alt suppresses hover highlights on ${selector}`, await hoverStyle(target) === before);
    };
    await win.keyboard.down('Alt');
    await recent.hover();
    const chip = await bg(recent);
    await other.hover();
    const pen = await bg(other);
    await dash.hover();
    check('Alt plus pointer movement does not highlight pen controls', chip === resting[0] && pen === resting[1] && await bg(dash) === resting[2]);
    for (const selector of ['.topbar .icon-btn', '.topbar .nb-title', '.split-btn .split-arrow', '.tool-options .icon-btn.star']) {
      await checkAltHover(selector);
    }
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
    if (onDesktop('native Alt menu', 'Electron menu bar')) {
      const noMenu = await app.evaluate(({ BrowserWindow, Menu }) => !Menu.getApplicationMenu() && !BrowserWindow.getAllWindows()[0].isMenuBarVisible());
      await win.keyboard.press('Alt');
      await win.keyboard.press('ArrowRight');
      await win.keyboard.press('ArrowDown');
      check('Alt and arrow keys leave notebook focus in the renderer', noMenu && await ed(() => document.hasFocus() && !document.activeElement.closest('.tool-options, .topbar')));
    }
    await recent.hover();
    check('pointer highlights return after Alt is released', await bg(recent) !== resting[0]);

    const size = win.locator('.tool-size');
    const sizeMenu = win.locator('.size-list');
    await size.hover();
    await shot('pen-size');
    check('hover opens a narrow, dark size menu with a highlighted preset', await ed(() => {
      const m = document.querySelector('.size-list');
      return m?.classList.contains('dark-menu') && m.querySelector('.menu-item.checked') &&
        !m.querySelector('.mi-tick') && m.getBoundingClientRect().width <= 64 &&
        m.getBoundingClientRect().top >= document.querySelector('.tool-options').getBoundingClientRect().bottom;
    }));
    await win.mouse.move(...point);
    check('the size list closes when the pointer leaves', await sizeMenu.waitFor({ state: 'detached', timeout: 1500 }).then(() => true, () => false));
    await win.keyboard.press('Escape');
    await win.keyboard.down('Alt');
    await size.hover();
    check('entering the size field with Alt held keeps its list closed', await sizeMenu.count() === 0);
    await win.keyboard.up('Alt');
    const r = await size.boundingBox();
    await win.mouse.move(r.x + 5, r.y + r.height / 2);
    check('the size list opens after releasing Alt and moving within the field', await sizeMenu.count() === 1);
    await win.keyboard.press('Escape');
    await win.mouse.move(...point);
    await win.mouse.down();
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
    await size.hover();
    await win.mouse.wheel(0, -120);
    await win.waitForFunction(() => window.__app.toolState.pen.size === 5.5);
    check('the wheel increments the size field', await size.inputValue() === '5.5');
    await win.locator('.tool-options').getByRole('button', { name: 'Increase size' }).click();
    check('the pen size stepper increases width', await size.inputValue() === '6');
    await win.locator('.tool-options').getByRole('button', { name: 'Decrease size' }).click();
    check('the pen size stepper decreases width', await size.inputValue() === '5.5');

    if (onDesktop('resizing with the assistant panel', 'the web build has no unlocked CLI panel')) {
      await ed(() => window.__app.active.aiPanel.open());
      await win.locator('.ai-panel').waitFor();
      await win.mouse.move(...point);
      await size.hover();
      await sizeMenu.getByRole('menuitem').first().hover();
      await win.setViewportSize({ width: 900, height: 640 });
      const overflowSize = win.locator('.tool-options .bar-more-pop:not(.open) .tool-size');
      await overflowSize.waitFor({ state: 'attached' });
      check('resizing closes the size list when its field moves into collapsed More', await sizeMenu.count() === 0);
      await win.keyboard.press('Escape');
      await win.setViewportSize({ width: 1500, height: 940 });
      await ed(() => window.__app.active.aiPanel.close());
    }

    await win.mouse.move(...point);
    await size.hover();
    await sizeMenu.waitFor();
    await win.keyboard.press('e');
    check('a keyboard tool switch closes the previous tool size list', await ed(() => window.__app.toolState.tool) === 'eraser' && await sizeMenu.count() === 0);
    await win.keyboard.press('Escape');
    await win.mouse.move(...point);
    await size.hover();
    await sizeMenu.waitFor();
    await win.keyboard.press('Control+Tab');
    check('switching tabs closes the size list', await ed(() => window.__app.active === null) && await sizeMenu.count() === 0);
    await win.keyboard.press('Escape');
    await win.keyboard.press('Control+Tab');

    await win.keyboard.press('s');
    await win.locator('.tool-options .fill-chip').click();
    const fillMenu = win.locator('.menu .color-grid');
    await size.hover();
    check('hovering shape size preserves the Fill menu', await fillMenu.count() === 1 && await sizeMenu.count() === 0);
    await fillMenu.locator('button[title="#fff6c8"]').click();
    check('choosing a shape fill applies it and dismisses the Fill menu', await fillMenu.count() === 0 &&
      await ed(() => window.__app.toolState.shape.fill) === '#fff6c8');
    await win.locator('.tool-options .fill-chip').click();
    await size.click({ button: 'right' });
    check('the size field context menu can replace the Fill menu', await fillMenu.count() === 0 && await sizeMenu.count() === 1);
    await win.keyboard.press('Escape');

    await ed(() => {
      const e = window.__app.active, { id } = e.pages[0];
      const stroke = { id: 'selection-example', t: 'pen', c: '#1558a3', s: 2, p: [100, 220, 0.5, 130, 230, 0.5], np: 1 };
      e.setPageData(id, { ...e.pageData(id), strokes: [stroke] });
      e.setTool('lasso');
      e.tools.select(0, id, new Set([stroke.id]), new Set());
    });
    await win.keyboard.down('Alt');
    await checkAltHover('.sel-toolbar .icon-btn');
    await win.keyboard.up('Alt');

    await ed(async () => {
      const e = window.__app.active;
      await e.pasteData({ text: 'Example text', html: '', files: [] });
    });
    await win.locator('.text-bar .tb-font').waitFor();
    await shot('text-controls');

    const textBar = win.locator('.text-bar');
    const boxMenu = win.locator('.box-menu');
    const checkCustomBox = async (mode, fill) => {
      await textBar.locator('.tb-box').click();
      await boxMenu.getByRole('button', { name: 'Custom', exact: true }).click();
      await boxMenu.locator(`.box-row:nth-child(1) button[title="${fill}"]`).click();
      const staysOpen = await boxMenu.locator(`.box-row:nth-child(1) button.on[title="${fill}"]`).count() === 1;
      if (staysOpen) {
        await boxMenu.locator('.box-row:nth-child(2) button[title="#3c4150"]').click();
        await boxMenu.getByRole('button', { name: 'Extra round', exact: true }).click();
      }
      const style = await ed(() => {
        const e = window.__app.active;
        const { bg, bc, br } = e.pageData(e.textBar.target.pageId).texts[0];
        return [bg, bc, br];
      });
      check(`Custom stays open for fill, border and corner changes while ${mode}`, staysOpen &&
        await boxMenu.locator('.box-chip.on', { hasText: 'Extra round' }).count() === 1 &&
        style[0] === fill && style[1] === '#3c4150' && style[2] === 14);
      // Dismiss without blurring the edited text or invoking a toolbar action.
      await textBar.dispatchEvent('pointerdown');
      await win.mouse.move(...point);
    };
    await checkCustomBox('selected', '#fff6c8');

    const textSize = win.locator('.text-bar .tb-size');
    const originalSize = Number(await textSize.inputValue());
    await win.locator('.text-bar').getByRole('button', { name: 'Increase size' }).click();
    check('the text size stepper increases the selected text size', Number(await textSize.inputValue()) === originalSize + 1);
    await win.locator('.text-bar').getByRole('button', { name: 'Decrease size' }).click();
    check('a three-digit text size fits beside visible steppers', await sizeFits(textSize));
    for (const [trigger, content] of [
      ['.tb-font', '.font-menu'], ['.tb-color', '.menu .color-grid'],
      ['.tb-box', '.box-menu'], ['button[title="More"]', '.menu .menu-item'],
    ]) {
      await win.locator('.text-bar').locator(trigger).click();
      await win.locator(content).first().waitFor();
      await textSize.hover();
      check(`hovering text size preserves the menu opened by ${trigger}`, await win.locator(content).count() > 0 &&
        await sizeMenu.count() === 0);
      await win.mouse.click(...point);
      await ed(() => {
        const e = window.__app.active, { id } = e.pages[0];
        e.tools.select(0, id, new Set(), new Set(e.pageData(id).texts.map((t) => t.id)));
      });
    }
    await textBar.locator('.tb-color').click();
    await fillMenu.locator('button[title="#d62828"]').click();
    check('choosing a text colour applies it and dismisses the colour menu', await fillMenu.count() === 0 &&
      await ed(() => window.__app.toolState.pen.color) === '#d62828');
    await textBar.locator('.tb-font').click();
    const fontMenu = win.locator('.font-menu');
    await fontMenu.getByRole('searchbox').fill('caveat');
    check('typing in font search keeps the menu open and filters choices',
      await fontMenu.getByRole('menuitem', { name: 'Caveat (handwriting)', exact: true }).isVisible() &&
      await fontMenu.locator('.menu-item[hidden]', { hasText: 'Calibri style' }).count() === 1);
    await fontMenu.getByRole('searchbox').press('Enter');
    check('choosing the filtered font applies it and dismisses the font menu', await fontMenu.count() === 0 &&
      await ed(() => window.__app.toolState.text.ff) === 'caveat');
    await textBar.getByRole('button', { name: 'More', exact: true }).click();
    const pasteFormatting = await ed(() => window.__app.settings.pasteFormatting);
    await win.getByRole('menuitem', { name: 'Paste formatting as plain text' }).click();
    check('choosing a text More option applies it and dismisses the menu', await win.locator('.menu').count() === 0 &&
      await ed(() => window.__app.settings.pasteFormatting) === !pasteFormatting);

    await ed(() => {
      const e = window.__app.active;
      const { pageId, ids } = e.textBar.target;
      e.setTool('text');
      e.editText(pageId, ids[0]);
    });
    await checkCustomBox('editing', '#ffd9cf');
    await textSize.hover();
    check('hovering the text size keeps focus in the text box', await sizeMenu.count() === 1 &&
      await ed(() => document.activeElement.matches('.textbox[contenteditable=true]')));
    await ed(() => window.__app.active.textBar.update());
    check('rebuilding the text bar closes its size list', await sizeMenu.count() === 0);
    await win.mouse.move(...point);
    await textSize.hover();
    await sizeMenu.waitFor();
    await win.keyboard.press('Escape');
    check('dismissing the text box with Escape closes its size list', await sizeMenu.count() === 0 &&
      await ed(() => !window.__app.active.textEdit));

    for (const viewport of [{ width: 1500, height: 940, tabScrolls: false }, { width: 700, height: 500, tabScrolls: true }]) {
      const size = `${viewport.width}×${viewport.height}`;
      await win.setViewportSize({ width: viewport.width, height: viewport.height });
      await ed(() => window.__app.showSettings('pen'));
      const dialog = win.getByRole('dialog', { name: 'Settings' });
      const tabs = dialog.locator('.settings-tab');
      const frame = await dialog.boundingBox();
      const nav = await dialog.locator('.settings-nav').boundingBox();
      check(`Settings fits inside the ${size} viewport`, frame.x >= 0 && frame.y >= 0 &&
        frame.x + frame.width <= viewport.width && frame.y + frame.height <= viewport.height);
      check(`Settings uses the ${size} window and keeps a margin`, frame.width >= Math.min(1280, viewport.width - 80) &&
        frame.height >= Math.min(960, viewport.height - 60) && frame.x >= 8 && frame.y >= 8, JSON.stringify(frame));
      for (const tab of await tabs.all()) {
        const key = await tab.getAttribute('data-key');
        await tab.click();
        check(`Settings frame and tab list stay put on ${key} at ${size}`,
          JSON.stringify(await dialog.boundingBox()) === JSON.stringify(frame) &&
          JSON.stringify(await dialog.locator('.settings-nav').boundingBox()) === JSON.stringify(nav));
      }
      await dialog.locator('[data-key=shortcuts]').click();
      check(`Keyboard shortcuts pane overflows at ${size}`,
        await dialog.locator('.settings-pane').evaluate((pane) => pane.scrollHeight > pane.clientHeight));
      if (viewport.tabScrolls) {
        const controls = dialog.locator('.settings-pane button:not(:disabled)');
        const offscreen = await controls.evaluateAll((buttons) => {
          if (!buttons.length) return -1;
          const bottom = buttons[0].closest('.settings-pane').getBoundingClientRect().bottom;
          return buttons.findIndex((b) => b.getBoundingClientRect().top >= bottom);
        });
        check(`Keyboard shortcuts has an off-screen control at ${size}`, offscreen > 0);
        if (offscreen > 0) {
          await controls.nth(offscreen - 1).evaluate((b) => b.focus({ preventScroll: true }));
          await win.keyboard.press('Tab');
          check(`Tab scrolls a shortcut into view without moving Settings at ${size}`,
            await controls.nth(offscreen).evaluate((b) => {
              const pane = b.closest('.settings-pane');
              const buttonBox = b.getBoundingClientRect();
              const paneBox = pane.getBoundingClientRect();
              return document.activeElement === b && pane.scrollTop > 0 && b.closest('.modal').scrollTop === 0 &&
                buttonBox.top >= paneBox.top && buttonBox.bottom <= paneBox.bottom;
            }) && JSON.stringify(await dialog.boundingBox()) === JSON.stringify(frame));
        }
      }
      await dialog.getByRole('button', { name: 'Done' }).click();
    }
    await win.setViewportSize({ width: 1500, height: 940 });
    await ed(() => window.__app.showSettings('general'));
    await shot('settings-general');
    check('General has no key field and keyboard shortcuts have a tab', await win.getByLabel('StudyNotes Pro key').count() === 0 &&
      await win.locator('.settings-tab[data-key=shortcuts]').count() === 1);
    if (onDesktop('assistant providers', 'requires the desktop provider settings')) {
      await win.locator('.settings-tab[data-key=ai]').click();
      await win.getByLabel('Chat with', { exact: true }).click();
      await win.getByRole('menuitemradio', { name: 'Claude Code' }).click();
      await shot('settings-ai');
      const engine = win.getByLabel('Chat with', { exact: true });
      if (await engine.evaluate((el) => el.tagName === 'BUTTON')) {
        await engine.press('Enter');
        await shot('settings-dropdown');
        await win.keyboard.press('ArrowDown');
        await win.keyboard.press('Enter');
        check('arrow keys and Enter save the chat engine', await ed(() => window.__app.settings.ai.engine) === 'codex');
        check('choosing a chat engine restores button focus', await engine.evaluate((el) => document.activeElement === el));
        await engine.press('Enter');
        await win.keyboard.press('g');
        await win.keyboard.press('Enter');
        check('typing a model prefix selects the matching engine', await ed(() => window.__app.settings.ai.engine) === 'agy');
        await engine.press('Enter');
        await win.keyboard.press('Escape');
        check('Escape closes the dropdown and returns focus to its button inside Settings', await engine.evaluate((el) =>
          document.activeElement === el && el.getAttribute('aria-expanded') === 'false'));
        await engine.press('Enter');
        await win.keyboard.press('Tab');
        check('Tab closes the dropdown and moves to the next control', await engine.getAttribute('aria-expanded') === 'false' &&
          await ed(() => document.activeElement.matches('.provider-head .icon-btn')));

        const notesFont = win.getByLabel('Notes font', { exact: true });
        await notesFont.click();
        const choices = win.locator('.choices-menu');
        const scrollbar = await choices.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.right - (el.offsetWidth - el.clientWidth) / 2, y: r.top + r.height / 2,
            scrollable: el.scrollHeight > el.clientHeight };
        });
        await win.mouse.click(scrollbar.x, scrollbar.y);
        await win.keyboard.press('ArrowDown');
        check('the Notes font dropdown keeps keyboard navigation after a scrollbar click', scrollbar.scrollable &&
          await ed(() => document.activeElement.matches('.choices-menu .menu-item')));
        await win.mouse.click(scrollbar.x, scrollbar.y);
        await win.keyboard.press('Escape');
        check('Escape after a scrollbar click closes only the dropdown and restores focus', await notesFont.count() === 1 &&
          await notesFont.evaluate((el) => document.activeElement === el && el.getAttribute('aria-expanded') === 'false'));
        // Recover the setup if Escape dismissed Settings on the unfixed build.
        if (!await notesFont.count()) await ed(() => window.__app.showSettings('ai'));
        await notesFont.click();
        const search = win.locator('.dark-menu .menu-search');
        await search.fill('caveat');
        await win.keyboard.press('ArrowDown');
        await win.keyboard.press('Enter');
        check('search and keyboard selection save Notes style font', await ed(() => window.__app.settings.notesStyle?.ff) === 'caveat');
        check('choosing a Notes font focuses the rebuilt dropdown button', await notesFont.evaluate((el) => document.activeElement === el));
        const night = win.getByRole('radio', { name: 'Night pastel', exact: true });
        await night.click();
        check('a preset card picks that notes style', await ed(() => window.__app.settings.notesStyle?.preset) === 'night' &&
          await night.getAttribute('aria-checked') === 'true');
        await win.getByText('Marker behind headings', { exact: true }).click();
        check('the marker switch saves into the notes style', await ed(() => window.__app.settings.notesStyle?.marker) === true);
      } else {
        check('Chat with uses the shared dropdown', false);
      }
    }
    await win.locator('.settings-tab[data-key=addons]').click();
    await shot('settings-addons');
    check('Add-ons omits built-in searchable scans and formatted paste', await win.locator('.addon', { hasText: 'Searchable scans' }).count() === 0 &&
      await win.locator('.addon', { hasText: 'Formulas and formatting on paste' }).count() === 0 &&
      await win.locator('.settings-tab[data-key=builtin]').count() === 0);
    await win.locator('.settings-tab[data-key=about]').click();
    check('About labels the Pro key in English', await win.getByLabel('StudyNotes Pro key', { exact: true }).count() === 1);
    await win.locator('.settings-tab[data-key=general]').click();
    await win.locator('[data-lang=ru]').click();
    await win.locator('.settings-tab[data-key=about]').click();
    check('reopening About after switching languages updates the Pro key label', await win.getByLabel('Ключ StudyNotes Pro', { exact: true }).count() === 1);
    await win.locator('.settings-tab[data-key=general]').click();
    await win.locator('[data-lang=en]').click();
    await win.locator('.settings-tab[data-key=about]').click();
    check('the Pro key label switches back to English', await win.getByLabel('StudyNotes Pro key', { exact: true }).count() === 1);
  } finally {
    await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((err) => { console.error(err); process.exit(2); });
