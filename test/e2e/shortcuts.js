const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, errors, finish } = require('./harness/report');
const { WEB, onDesktop, launch } = require('./harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-keys-'));
  let app;
  const open = async () => {
    const session = await launch({ tmp });
    app = session.app;
    return session;
  };
  try {
    let { win, ed } = await open();
    const row = (label) => win.getByRole('row').filter({ hasText: label });
    const ink = () => row(WEB ? 'Laser pointer' : 'Handwriting becomes text (live)');
    const defaultKey = WEB ? 'K' : 'Ctrl+Space';
    const record = (r, key) => r.getByRole('button', { name: key, exact: true }).click({ timeout: 5000 });
    const closeSettings = () => win.getByRole('button', { name: 'Done', exact: true }).click();
    await ed(() => window.__app.showSettings('shortcuts'));
    const settings = win.getByRole('dialog', { name: 'Settings' });
    check('the shortcuts are grouped into three sections',
      JSON.stringify(await settings.locator('.shortcut-group-title').allTextContents()) ===
        JSON.stringify(['StudyNotes features', 'Tools', 'Fixed shortcuts and gestures']));
    const search = settings.getByRole('searchbox', { name: 'Search shortcuts' });
    check('no empty-result message shows before a search', !await settings.getByText('No matching shortcuts', { exact: true }).isVisible());
    await search.fill('laser');
    check('search finds a command by its name and hides the other rows and sections',
      await row('Laser pointer').isVisible() && await settings.getByRole('row').filter({ visible: true }).count() === 1 &&
      await settings.locator('.shortcut-group').filter({ visible: true }).count() === 1);
    await search.fill(WEB ? 'ctrl j' : 'ctrl e');
    check('search finds a command by its keys', await row(WEB ? 'AI assistant' : 'Study session: start, pause, go on').isVisible() &&
      !await row('Laser pointer').isVisible());
    await search.fill('no such shortcut');
    check('a search without a match says so', await settings.getByText('No matching shortcuts', { exact: true }).isVisible() &&
      await settings.getByRole('row').filter({ visible: true }).count() === 0);
    await search.fill('');
    check('a fixed gesture is listed without a button', await row('Pan (any tool)').isVisible() &&
      await row('Pan (any tool)').getByRole('button').count() === 0);
    check('an unchanged key offers no reset', await settings.getByRole('button', { name: 'Reset to default' }).count() === 0);
    await record(ink(), defaultKey);
    check('a click asks for the new keys in place', await ink().getByRole('button', { name: 'Press shortcut' }).isVisible());
    await win.keyboard.press('Escape');
    check('Escape cancels recording and leaves Settings open', await ink().getByRole('button', { name: defaultKey, exact: true }).isVisible());
    await record(ink(), defaultKey);
    if (onDesktop('global shortcut event', 'Electron study hotkey')) {
      // The test harness leaves OS hotkeys free. Deliver the same event as main.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('study:hotkey', false, 'Ctrl+E'));
    }
    const conflict = ink().locator('.shortcut-conflict');
    if (onDesktop('study key conflict', 'study session is unavailable')) {
      await conflict.getByText('Already used by').waitFor();
      check('a binding used by another command is refused and names it',
        (await conflict.textContent()) === 'Already used by Study session: start, pause, go on (also in other apps)',
        await conflict.textContent());
    }
    await win.keyboard.press('Control+C');
    check('a standard shortcut is also refused, and the button keeps listening',
      (await conflict.textContent()) === 'That shortcut is already in use.' &&
      await ink().getByRole('button', { name: 'Press shortcut' }).isVisible());
    await win.keyboard.press('Control+Shift+Q');
    await ink().getByRole('button', { name: 'Ctrl+Shift+Q', exact: true }).waitFor();
    check('a changed key offers its reset and the message is gone',
      await ink().getByRole('button', { name: 'Reset to default' }).isVisible() && (await conflict.textContent()) === '' &&
      await settings.getByRole('button', { name: 'Reset to default' }).count() === 1);
    if (onDesktop('study shortcut', 'desktop capture')) {
      const study = () => row('Study session: start, pause, go on');
      await record(study(), 'Ctrl+E');
      await win.keyboard.press('Control+Shift+E');
      await study().getByRole('button', { name: 'Ctrl+Shift+E', exact: true }).waitFor();
    }
    await closeSettings();
    await app.close();
    ({ win, ed } = await open());
    await ed(async () => {
      const rel = await window.api.createNotebook('', { title: 'Key bindings', paper: 'lined', pageCount: 1 });
      await window.__app.openNotebook(rel);
    });
    await win.keyboard.press(WEB ? 'k' : 'Control+Space');
    check('the old binding no longer toggles live ink or pans', WEB ? await ed(() => window.__app.toolState.tool !== 'laser') : await ed(() => !window.__app.settings.liveInk && !window.__app.active.tools.spaceHeld));
    await win.keyboard.press('Control+Shift+Q');
    check('the new binding works after restarting', WEB ? await ed(() => window.__app.toolState.tool === 'laser') : await ed(() => window.__app.settings.liveInk === true));
    if (onDesktop('study session', 'desktop capture')) {
      await win.keyboard.press('Control+E');
      check('the old study binding no longer starts a session', await ed(() => window.api.studyState()) === null);
      await win.keyboard.press('Control+Shift+E');
      await win.waitForFunction(async () => (await window.api.studyState())?.toggleKey === 'Ctrl+Shift+E');
      check('the new study binding starts a session', true);
      await ed(() => window.api.studyFinish(true));
    }
    await ed(() => window.__app.showSettings('shortcuts'));
    await ink().getByRole('button', { name: 'Reset to default' }).click();
    await ink().getByRole('button', { name: defaultKey, exact: true }).waitFor();
    check('the reset disappears with the default key', await ink().getByRole('button', { name: 'Reset to default' }).count() === 0);
    await closeSettings();
    if (WEB) await win.keyboard.press('p');
    await win.keyboard.press(WEB ? 'k' : 'Control+Space');
    check('Reset restores the default binding', WEB ? await ed(() => window.__app.toolState.tool === 'laser') : await ed(() => window.__app.settings.liveInk === false));
    await win.setViewportSize({ width: 390, height: 844 });
    await ed(() => window.__app.showSettings('shortcuts'));
    const sideways = await win.locator('.settings-pane').evaluate((el) => el.scrollWidth - el.clientWidth);
    check('the shortcuts do not scroll sideways on a narrow screen', sideways <= 0, String(sideways));
    await win.setViewportSize({ width: 1280, height: 800 });
    const find = win.getByRole('searchbox', { name: 'Search shortcuts' });
    await find.fill('pen');
    await find.press('Enter');
    check('Enter in the search field keeps Settings open', await find.isVisible());
  } finally {
    if (app) await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((err) => { console.error(err); process.exit(2); });
