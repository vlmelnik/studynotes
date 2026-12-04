// Updates: with a newer release (faked) the Library shows "Update to …"; a
// click asks first, then starts the update. Without one the button stays hidden.
// usage: node test/e2e/app-update.js (Linux: xvfb-run -a -s "-screen 0 1600x1000x24" ...)
const path = require('path');
const fs = require('fs');
const os = require('os');
const { check, finish, errors } = require('./harness/report');
const { launch } = require('./harness/app');

(async () => {
  let tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-upd-'));
  let { app, win } = await launch({ tmp });
  await win.waitForFunction(() => document.querySelector('.library'));
  await win.waitForTimeout(1200);
  check('no newer release: no update button', await win.locator('.update-btn').isHidden());
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-upd-'));
  ({ app, win } = await launch({ tmp, env: { STUDYNOTES_UPDATE_FAKE: '99.0.0' } }));
  await win.waitForFunction(() => document.querySelector('.library'));
  const btn = win.locator('.update-btn');
  await btn.waitFor({ state: 'visible', timeout: 5000 });
  check('a newer release: "Update to 99.0.0" next to the title', (await btn.textContent()).includes('Update to 99.0.0'));
  const order = await win.evaluate(() => { const t = document.querySelector('.lib-title'); return t && t.contains(document.querySelector('.crumbs')) && t.contains(document.querySelector('.update-btn')); });
  check('the button sits between the title and the search field', order);
  await btn.click();
  await win.locator('.modal').getByRole('button', { name: 'Update' }).click();
  await win.waitForFunction(() => document.querySelector('.update-btn').disabled);
  check('after "Update" the button is busy (download started)', true);
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  finish(errors);
})().catch((e) => { console.error(e); process.exit(2); });
