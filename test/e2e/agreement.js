// The agreement at the first start: shown until accepted (Esc brings it
// back), remembered after a restart, shown again from Settings → About.
// usage: node test/e2e/agreement.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, errors, finish } = require('./harness/report');
const { launch } = require('./harness/app');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-agree-'));
  const env = { STUDYNOTES_AGREEMENT: '1' };
  let { app, win, ed } = await launch({ tmp, env });
  try {
    const dialog = win.locator('.modal', { hasText: 'Welcome to StudyNotes' });
    await dialog.waitFor();
    check('the first start shows the agreement', /Usage count/.test(await dialog.textContent()));
    const pro = win.getByRole('dialog', { name: 'StudyNotes Pro', exact: true });
    await ed(() => window.__app.openPro());
    check('the Pro showcase waits behind agreement acceptance', !await pro.isVisible());
    await win.keyboard.press('Escape');
    await win.waitForTimeout(200);
    check('Esc does not get past it', await dialog.isVisible());
    check('the focus is on its button and it has a name', await ed(() => document.activeElement.textContent === 'Accept and continue' && !!document.getElementById(document.querySelector('.modal').getAttribute('aria-labelledby'))));
    await dialog.getByRole('button', { name: 'Accept and continue' }).click();
    await dialog.waitFor({ state: 'detached' });
    check('accepting closes it', (await ed(() => window.__app.settings.agreement)) === 1);
    await pro.waitFor();
    check('the deferred Pro showcase opens after acceptance', await pro.isVisible());
    await app.close(); // (right away: the acceptance is on disk before the dialog closes)
    ({ app, win, ed } = await launch({ tmp, env }));
    await win.waitForFunction(() => document.querySelector('.library'));
    await win.waitForTimeout(500);
    check('after a restart it is not asked again', (await win.locator('.modal', { hasText: 'Welcome to StudyNotes' }).count()) === 0);
    await ed(() => window.__app.showSettings('about'));
    await win.getByRole('button', { name: 'Terms and privacy' }).click();
    check('Settings → About shows the text again', await win.locator('.modal', { hasText: 'Terms and privacy' }).locator('text=Usage count').isVisible());
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
