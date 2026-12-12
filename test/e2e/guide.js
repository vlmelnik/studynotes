// Run after npm run build: node test/e2e/guide.js.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { onDesktop, launch, root } = require('./harness/app');
const { check, finish } = require('./harness/report');
const { GUIDE_ENTRIES, GUIDE_LABEL, GUIDE_MEDIA_BASE } = require('../../src/shared/guide');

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
    let release = null; // holds a response back while the placeholder is checked
    // Keep the real CDN URL and CSP in play while simulating an unreachable host.
    await win.route(GUIDE_MEDIA_BASE + '*', async (route) => {
      const url = route.request().url();
      requested.push(url);
      if (!unreachable) {
        const entry = GUIDE_ENTRIES.find(({ media }) => media && GUIDE_MEDIA_BASE + media === url);
        if (!entry) throw new Error('Unexpected guide media request: ' + url);
        if (release) await release.promise;
        await route.fulfill({
          path: path.join(root, 'docs/guide/media', entry.media),
          contentType: entry.media.endsWith('.webp') ? 'image/webp' : 'video/webm',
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
    await search.fill('folders and notebooks');
    check('search filters topics and their groups', await list.getByRole('button').count() === 1 &&
      await list.getByRole('button', { name: 'Folders and notebooks' }).isVisible() &&
      await list.getByRole('heading', { name: 'Pro' }).count() === 0);
    release = Promise.withResolvers();
    await list.getByRole('button', { name: 'Folders and notebooks' }).click();
    const box = settings.locator('.guide-media');
    await settings.locator('.guide-loading').waitFor();
    const waiting = await box.boundingBox();
    check('a placeholder of the final size with a loading animation shows while a picture loads',
      await settings.getByText('Loading the picture…', { exact: true }).isVisible() &&
      await settings.getByRole('progressbar').isVisible() && Math.abs(waiting.width / waiting.height - 1.6) < 0.02 &&
      await settings.locator('.guide-spinner').evaluate((el) => getComputedStyle(el).animationName !== 'none') &&
      !await settings.locator('.guide-media img').isVisible(), JSON.stringify(waiting));
    release.resolve();
    release = null;
    const picture = settings.locator('.guide-media img');
    await picture.waitFor();
    const shown = await box.boundingBox();
    check('the screenshot replaces the placeholder without moving anything',
      await settings.locator('.guide-loading').count() === 0 && shown.y === waiting.y && shown.height === waiting.height &&
      await picture.evaluate((el) => el.naturalWidth === 1280 && el.naturalHeight === 800), JSON.stringify(shown));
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

    await list.getByRole('button', { name: 'Scribble to erase' }).waitFor();
    await search.fill('folders and notebooks');
    await list.getByRole('button', { name: 'Folders and notebooks' }).click();
    await settings.getByText('The picture needs an internet connection', { exact: true }).waitFor();
    check('an unreachable screenshot says so', await picture.count() === 0);

    unreachable = false;
    // (study sessions are Windows only: elsewhere the Guide does not list that topic)
    const listed = GUIDE_ENTRIES.filter(({ id, media }) => media !== 'scribble-erase.webm' && (id !== 'study-capture' || process.platform === 'win32'));
    for (const { id, media } of listed) {
      if (['handwriting', 'drive', 'backups', 'recognize-text', 'study-capture', 'study-roles', 'dictation', 'liveInk', 'editableScans', 'mcp'].includes(id) &&
          !onDesktop('guide: ' + id, 'topic hidden in the standard web build')) continue;
      await ed((id) => window.__app.openGuide(id), id);
      const detail = settings.locator(`.guide-detail[data-id="${id}"]`);
      if (media.endsWith('.webm')) {
        await win.waitForFunction(() => document.querySelector('.guide video')?.readyState >= 2, null, { timeout: 10000 });
        check(id + ' has a playable guide clip',
          requested.includes(GUIDE_MEDIA_BASE + media) && await video.evaluate((el) => el.duration >= 4.8 && el.duration < 8));
      } else {
        await detail.locator('img').waitFor();
        check(id + ' has a guide screenshot', requested.includes(GUIDE_MEDIA_BASE + media) &&
          await detail.locator('img').evaluate((el) => el.naturalWidth === 1280));
      }
    }

    await settings.getByRole('button', { name: 'AI assistant', exact: true }).click();
    await settings.getByRole('button', { name: 'What does it do?' }).click();
    const topic = settings.locator('.guide-detail[data-id="ai"]');
    check('the locked AI Settings link opens its topic in the same dialog', await topic.isVisible() &&
      await win.getByRole('dialog').count() === 1 && await guide.evaluate((el) => el.classList.contains('active')));
    check('locked Pro topics show the Pro tag and a way to enter a key',
      await topic.locator('.pro-tag').isVisible() && await topic.getByRole('button', { name: 'Get StudyNotes Pro' }).isVisible());
    await topic.getByRole('button', { name: 'Get StudyNotes Pro' }).click();
    const pro = settings.locator('.pro-page');
    check('the guide opens the Pro section in the same window', await pro.isVisible() && await win.getByRole('dialog').count() === 1 &&
      await settings.locator('.settings-tab[data-key=pro]').evaluate((el) => el.classList.contains('active')));
    await pro.getByRole('button', { name: 'I have a key', exact: true }).click();
    check('I have a key opens About and focuses the key', await settings.getByLabel('StudyNotes Pro key')
      .evaluate((el) => el === document.activeElement));
    await settings.getByRole('button', { name: 'Done' }).click();
    await ed(() => window.__app.openGuide('ai'));
    check('openGuide also opens Settings from the library', await topic.isVisible());

  } finally {
    await app?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  finish(errors, { ignore: /net::ERR_ADDRESS_UNREACHABLE/ });
})().catch((error) => { console.error(error); process.exit(2); });
