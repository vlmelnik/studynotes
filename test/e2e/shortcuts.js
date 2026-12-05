const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');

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
    const ink = () => row('Handwriting becomes text (live)');
    const record = (r, key) => r.getByRole('button', { name: key, exact: true }).click({ timeout: 5000 });
    const closeSettings = () => win.getByRole('button', { name: 'Done', exact: true }).click();
    await ed(() => window.__app.showSettings('shortcuts'));
    check('Settings marks the three StudyNotes shortcuts', await win.locator('.shortcut-badge').count() === 3);
    await record(ink(), 'Ctrl+Space');
    await win.keyboard.press('Escape');
    check('Escape cancels recording and leaves Settings open', await ink().getByRole('button', { name: 'Ctrl+Space', exact: true }).isVisible());
    await record(ink(), 'Ctrl+Space');
    // The test harness leaves OS hotkeys free. Deliver the same event as main.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('study:hotkey', false, 'Ctrl+E'));
    await win.getByText('That shortcut is already in use.', { exact: true }).waitFor();
    check('a binding used by another command is refused', await win.getByText('That shortcut is already in use.', { exact: true }).isVisible());
    await win.keyboard.press('Control+C');
    check('a standard shortcut is also refused', await ink().getByRole('button', { name: 'Press a key combination…' }).isVisible());
    await win.keyboard.press('Control+Shift+Q');
    await ink().getByRole('button', { name: 'Ctrl+Shift+Q', exact: true }).waitFor();
    const study = () => row('Study session: start, pause, go on');
    await record(study(), 'Ctrl+E');
    await win.keyboard.press('Control+Shift+E');
    await study().getByRole('button', { name: 'Ctrl+Shift+E', exact: true }).waitFor();
    await closeSettings();
    await app.close();
    ({ win, ed } = await open());
    await ed(async () => {
      const rel = await window.api.createNotebook('', { title: 'Key bindings', paper: 'lined', pageCount: 1 });
      await window.__app.openNotebook(rel);
    });
    await win.keyboard.press('Control+Space');
    check('the old binding no longer toggles live ink or pans', await ed(() => !window.__app.settings.liveInk && !window.__app.active.tools.spaceHeld));
    await win.keyboard.press('Control+Shift+Q');
    check('the new binding works after restarting', await ed(() => window.__app.settings.liveInk === true));
    await win.keyboard.press('Control+E');
    check('the old study binding no longer starts a session', await ed(() => window.api.studyState()) === null);
    await win.keyboard.press('Control+Shift+E');
    await win.waitForFunction(async () => (await window.api.studyState())?.toggleKey === 'Ctrl+Shift+E');
    check('the new study binding starts a session', true);
    await ed(() => window.api.studyFinish(true));
    await ed(() => window.__app.showSettings('shortcuts'));
    await ink().getByRole('button', { name: 'Reset to default' }).click();
    await ink().getByRole('button', { name: 'Ctrl+Space', exact: true }).waitFor();
    await closeSettings();
    await win.keyboard.press('Control+Space');
    check('Reset restores the default binding', await ed(() => window.__app.settings.liveInk === false));
  } finally {
    if (app) await app.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((err) => { console.error(err); process.exit(2); });
