// Run after npm run build: node test/e2e/guide.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launch, root } = require('./harness/app');
const { check, finish } = require('./harness/report');
const { GUIDE_LABEL, GUIDE_MEDIA_BASE } = require('../../src/shared/guide');

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-guide-e2e-'));
  const errors = [];
  let app;
  try {
    const session = await launch({ tmp, env: { STUDYNOTES_PRO_LOCKED: '1' }, errors });
    ({ app } = session);
    const { win, ed } = session;
    win.setDefaultTimeout(10000);
    const requested = [];
    let unreachable = false;
    // Keep the real CDN URL and CSP in play while simulating an unreachable host.
    await win.route(GUIDE_MEDIA_BASE + '*', async (route) => {
      const url = route.request().url();
      requested.push(url);
      if (!unreachable) {
        await route.fulfill({
          path: path.join(root, 'docs/guide/media/scribble-erase.webm'),
          contentType: 'video/webm',
          headers: { 'Access-Control-Allow-Origin': '*' },
        });
      } else {
        await route.abort('addressunreachable');
      }
    });

    await ed(() => window.__app.showSettings());
    const settings = win.getByRole('dialog', { name: 'Settings' });
    const guide = settings.getByRole('button', { name: GUIDE_LABEL, exact: true });
    await guide.click();
    const list = settings.getByRole('navigation', { name: 'Guide topics' });
    const search = settings.getByRole('searchbox', { name: 'Search the guide' });
    check('the Guide tab opens with grouped topics and does not request clips', await search.isVisible() &&
      await list.getByRole('heading', { name: 'Writing & ink' }).isVisible() && requested.length === 0);
    await search.fill('lasso and selection');
    check('search filters topics and their groups', await list.getByRole('button').count() === 1 &&
      await list.getByRole('button', { name: 'Lasso and selection' }).isVisible() &&
      await list.getByRole('heading', { name: 'Pro' }).count() === 0);
    await list.getByRole('button', { name: 'Lasso and selection' }).click();
    check('text-only topics open without fetching a clip', await settings.locator('.guide-detail[data-id="lasso"]').isVisible() &&
      requested.length === 0);
    await search.fill('scribble');
    await list.getByRole('button', { name: 'Scribble to erase' }).click();
    const video = settings.locator('video');
    await win.waitForFunction(() => document.querySelector('.guide video')?.readyState >= 2);
    check('choosing a topic loads a muted looping clip', await video.evaluate((el) =>
      el.autoplay && el.loop && el.muted && el.playsInline && el.duration >= 5 && el.duration <= 8));

    unreachable = true;
    await list.getByRole('button', { name: 'Scribble to erase' }).click();
    await settings.getByText('The clip needs an internet connection', { exact: true }).waitFor();
    check('unreachable media leaves the explanation and an offline note visible',
      await settings.getByText('Scribble back and forth', { exact: false }).isVisible() &&
      await video.count() === 0 && requested.filter((url) => url === GUIDE_MEDIA_BASE + 'scribble-erase.webm').length === 2);

    await settings.getByRole('button', { name: 'AI assistant', exact: true }).click();
    await settings.getByRole('button', { name: 'What does it do?' }).click();
    const topic = settings.locator('.guide-detail[data-id="ai"]');
    check('the locked AI Settings link opens its topic in the same dialog', await topic.isVisible() &&
      await win.getByRole('dialog').count() === 1 && await guide.evaluate((el) => el.classList.contains('active')));
    check('locked Pro topics show the Pro tag and a way to enter a key',
      await topic.locator('.pro-tag').isVisible() && await topic.getByRole('button', { name: 'Get StudyNotes Pro' }).isVisible());
    await topic.getByRole('button', { name: 'Get StudyNotes Pro' }).click();
    check('the Pro button opens About and focuses the key', await settings.getByLabel('StudyNotes Pro key')
      .evaluate((el) => el === document.activeElement));
    await settings.getByRole('button', { name: 'Done' }).click();
    await ed(() => window.__app.openGuide('ai'));
    check('openGuide also opens Settings from the library', await topic.isVisible());

  } finally {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors, { ignore: /net::ERR_ADDRESS_UNREACHABLE/ });
})().catch((error) => { console.error(error); process.exitCode = 2; });
