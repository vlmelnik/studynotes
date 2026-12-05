// Web build smoke test: serves dist-web/ over a local static HTTP server,
// opens it in plain Playwright Chromium (no Electron), creates a notebook,
// draws a stroke, adds a text box and a picture, reloads the page, checks
// everything persisted in IndexedDB and renders cleanly, and asserts zero
// page errors.
// usage: npm run build:web && npm run test:web
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { chromium } = require('playwright-core');
const { check, errors, finish } = require('./harness/report');
const { at } = require('./harness/page');

const DIST_WEB = path.resolve(__dirname, '..', '..', 'dist-web');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.icc': 'application/octet-stream',
  '.map': 'application/json',
};

// Tiny static file server for dist-web/.
function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/away.html') {
        const html = Buffer.from('<!doctype html><html><head><link rel="icon" href="data:,"><title>Away</title></head><body>Away</body></html>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
        res.end(html);
        return;
      }
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const abs = path.resolve(rootDir, rel);
      if (abs !== rootDir && !abs.startsWith(rootDir + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      fs.stat(abs, (err, st) => {
        if (err || !st.isFile()) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        const type = MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-cache' });
        fs.createReadStream(abs).pipe(res);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

// Launch Playwright Chromium, falling back to system Chrome / Edge if no
// bundled Playwright browser is installed.
async function launchChromium() {
  const custom = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.CHROME_BIN;
  const base = { headless: true, ignoreDefaultArgs: ['--disable-back-forward-cache'] };
  const attempts = custom
    ? [{ ...base, executablePath: custom }]
    : [base, { ...base, channel: 'chrome' }, { ...base, channel: 'msedge' }];
  let lastErr;
  for (const opts of attempts) {
    try {
      return await chromium.launch(opts);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

// Build a minimal valid solid-color RGBA PNG (width x height) without external deps.
function makePng(width, height, [r, g, b, a]) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0; // filter: None
    for (let x = 0; x < width; x++) {
      const off = row + 1 + x * 4;
      raw[off] = r; raw[off + 1] = g; raw[off + 2] = b; raw[off + 3] = a;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

(async () => {
  if (!fs.existsSync(path.join(DIST_WEB, 'index.html'))) {
    console.error('dist-web/index.html not found – run `npm run build:web` first');
    process.exit(1);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-web-smoke-'));
  const samplePng = path.join(tmp, 'sample.png');
  fs.writeFileSync(samplePng, makePng(32, 24, [42, 120, 210, 255]));

  const { server, url } = await startStaticServer(DIST_WEB);
  let browser = null;
  try {
    browser = await launchChromium();
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

    const ed = (fn, arg) => page.evaluate(fn, arg);
    const pageData = () => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });

    // ---------- 1. Boot in plain Chromium ----------
    await page.goto(url + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });

    // Accept the Welcome agreement modal on first load.
    const agreeBtn = page.locator('.modal-actions .btn-primary', { hasText: 'Accept and continue' });
    const showedAgreement = await agreeBtn.isVisible().catch(() => false);
    if (showedAgreement) {
      await agreeBtn.click();
      await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
    }
    check('boot: web app loads in Chromium and accepts agreement', showedAgreement);

    const bootInfo = await ed(() => ({
      caps: window.__app.info.capabilities,
      pro: window.__app.info.pro,
      platform: window.__app.info.platform,
    }));
    check(
      'boot: capabilities are all off and Pro defaults to locked (no key)',
      bootInfo.platform === 'web'
        && Object.values(bootInfo.caps).every((v) => v === false)
        && bootInfo.pro && bootInfo.pro.pro === false && bootInfo.pro.reason === 'no key',
      JSON.stringify(bootInfo)
    );

    // ---------- 2. Create and open a notebook ----------
    const rel = await ed(async () => {
      const r = await window.api.createNotebook('', { title: 'Web Smoke', paper: 'lined', pageCount: 2 });
      await window.__app.openNotebook(r);
      return r;
    });
    await page.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0);
    await page.waitForTimeout(300);
    const pageCount = await ed(() => window.__app.active.pages.length);
    check('notebook: created and opened with 2 pages', pageCount === 2, `${pageCount} pages`);

    // ---------- 3. Draw a stroke ----------
    await page.keyboard.press('p');
    const [sx0, sy0] = await at(ed, 100, 180);
    await page.mouse.move(sx0, sy0);
    await page.mouse.down();
    for (let i = 1; i <= 30; i++) {
      const [x, y] = await at(ed, 100 + i * 8, 180 + Math.sin(i / 3) * 15);
      await page.mouse.move(x, y, { steps: 2 });
    }
    await page.mouse.up();
    await page.waitForTimeout(250);
    const drawn = (await pageData()).strokes;
    check('stroke: one pen stroke is drawn', drawn.length === 1 && drawn[0].p.length >= 30 * 3, `${drawn.length} stroke(s)`);

    // ---------- 4. Add a text box ----------
    await page.keyboard.press('t');
    const [tx, ty] = await at(ed, 140, 300);
    await page.mouse.click(tx, ty);
    await page.waitForSelector('.textbox[contenteditable="true"]', { timeout: 10000 });
    await page.keyboard.type('Hello from web build');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const textsBefore = (await pageData()).texts;
    check(
      'textbox: text box is added with typed text',
      textsBefore.length === 1 && textsBefore[0].text.includes('Hello from web build'),
      JSON.stringify(textsBefore.map((t) => t.text))
    );

    // ---------- 5. Add a picture via the browser file picker ----------
    const chooserPromise = page.waitForEvent('filechooser');
    await page.locator('.topbar button[title*="Insert picture, table"]').click();
    await page.locator('.menu .menu-item', { hasText: /Picture/i }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles(samplePng);
    await page.waitForFunction(() => {
      const e = window.__app.active;
      const d = e.pageData(e.pages[0].id);
      return d.items.some((it) => it.type === 'img');
    }, null, { timeout: 10000 });
    await page.waitForTimeout(300);

    const picBefore = await ed(async () => {
      const e = window.__app.active;
      const it = e.pageData(e.pages[0].id).items.find((x) => x.type === 'img');
      if (!it) return null;
      const url = e.assetUrl(it.src);
      e.loadedImage(it.src);
      const img = e.images.get(it.src);
      if (img && !img.complete) {
        await new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
      }
      return {
        src: it.src,
        url,
        naturalWidth: img ? img.naturalWidth : 0,
        naturalHeight: img ? img.naturalHeight : 0,
      };
    });
    check(
      'picture: inserted via file picker and rendered from a blob URL',
      !!picBefore && /^blob:/.test(picBefore.url) && picBefore.naturalWidth === 32 && picBefore.naturalHeight === 24,
      JSON.stringify(picBefore)
    );

    // ---------- 6. Flush, reload, and verify persistence ----------
    await ed(() => window.__app.active.flush());
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });
    await page.waitForTimeout(300);

    const agreementAgain = await page.locator('.modal-actions .btn-primary', { hasText: 'Accept and continue' }).isVisible().catch(() => false);
    check('reload: saved agreement suppresses welcome modal after reload', !agreementAgain);

    const listedAfter = await ed(async () => (await window.api.list('')).notebooks.map((n) => n.path));
    check('reload: notebook still listed in library', listedAfter.includes(rel), JSON.stringify(listedAfter));

    await ed((r) => window.__app.openNotebook(r), rel);
    await page.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0);
    await page.waitForTimeout(300);

    const after = await ed(async () => {
      const e = window.__app.active;
      const d = e.pageData(e.pages[0].id);
      const it = d.items.find((x) => x.type === 'img');
      let imgInfo = null;
      if (it) {
        const url = e.assetUrl(it.src);
        e.loadedImage(it.src);
        const img = e.images.get(it.src);
        if (img && !img.complete) {
          await new Promise((r) => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
        }
        imgInfo = { src: it.src, url, naturalWidth: img ? img.naturalWidth : 0, naturalHeight: img ? img.naturalHeight : 0 };
      }
      return {
        pages: e.pages.length,
        strokes: d.strokes,
        texts: d.texts,
        imgInfo,
      };
    });

    check(
      'reload: stroke persisted with exact point count',
      after.pages === 2 && after.strokes.length === 1 && after.strokes[0].p.length === drawn[0].p.length,
      `${after.strokes.length} stroke(s)`
    );
    check(
      'reload: text box persisted with text',
      after.texts.length === 1 && after.texts[0].text.includes('Hello from web build'),
      JSON.stringify(after.texts.map((t) => t.text))
    );
    check(
      'reload: picture persisted and renders from a fresh blob URL',
      !!after.imgInfo
        && after.imgInfo.src === picBefore.src
        && /^blob:/.test(after.imgInfo.url)
        && after.imgInfo.naturalWidth === 32
        && after.imgInfo.naturalHeight === 24,
      JSON.stringify(after.imgInfo)
    );

    // ---------- 7. Multi-tab lock: second tab shows notice and never writes ----------
    const page2 = await context.newPage();
    page2.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    await page2.goto(url + '/index.html', { waitUntil: 'load' });
    await page2.waitForSelector('.web-lock-notice', { timeout: 10000 });
    const lockInfo = await page2.evaluate(() => ({
      text: document.body.textContent || '',
      hasApp: !!window.__app,
      hasApi: !!window.api,
    }));
    check(
      'multi-tab: second tab shows "StudyNotes is open in another tab" and never writes',
      /StudyNotes is open in another tab/i.test(lockInfo.text) && !lockInfo.hasApp && !lockInfo.hasApi,
      JSON.stringify(lockInfo)
    );
    await page2.close();

    // ---------- 7b. Browser Back (bfcache): navigating away and going back keeps writes working ----------
    await ed(() => { window.__beforeBackNav = true; });
    await page.goto(url + '/away.html', { waitUntil: 'load' });
    await page.goBack({ waitUntil: 'commit' });
    // If restored from bfcache, pageshow(persisted) triggers a clean reload so __beforeBackNav clears.
    await page.waitForFunction(
      () => !window.__beforeBackNav && document.querySelector('.library') && window.__app && window.__app.info,
      null,
      { timeout: 10000 }
    ).catch(() => {});
    const afterBack = await ed(async (r) => {
      try {
        const probe = await window.api.createFolder('', 'BackProbe');
        await window.api.trash(probe);
        await window.api.emptyTrash();
        await window.__app.openNotebook(r);
        const e = window.__app.active;
        const d = e.pageData(e.pages[0].id);
        const it = d.items.find((x) => x.type === 'img');
        const assetUrl = it ? e.assetUrl(it.src) : '';
        return { ok: true, reloaded: !window.__beforeBackNav, assetUrl };
      } catch (err) {
        return { ok: false, reloaded: !window.__beforeBackNav, code: err && err.code, message: String(err && err.message || err) };
      }
    }, rel);
    check(
      'bfcache: navigating away and pressing Back restores a working writable editor',
      afterBack.ok && /^blob:/.test(afterBack.assetUrl),
      JSON.stringify(afterBack)
    );

    // ---------- 7c. Missing Web Locks opens library read-only with clear message ----------
    const roPage = await context.newPage();
    roPage.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    await roPage.addInitScript(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    });
    await roPage.goto(url + '/index.html', { waitUntil: 'load' });
    await roPage.waitForSelector('.web-readonly-banner', { timeout: 10000 });
    await roPage.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 15000 });
    const roInfo = await roPage.evaluate(async (r) => {
      const banner = document.querySelector('.web-readonly-banner');
      const listed = (await window.api.list('')).notebooks.map((n) => n.path);
      let writeErr = null;
      try {
        await window.api.createFolder('', 'ShouldFail');
      } catch (err) {
        writeErr = { code: err && err.code, message: String(err && err.message || err) };
      }
      return {
        bannerText: banner ? banner.textContent : '',
        readOnly: window.__app.info.readOnly,
        hasNotebook: listed.includes(r),
        writeErr,
      };
    }, rel);
    check(
      'no-locks: opens library read-only with clear message and blocks writes',
      roInfo.bannerText === 'This browser cannot guarantee safe saving – StudyNotes opens read-only'
        && roInfo.readOnly === true
        && roInfo.hasNotebook === true
        && roInfo.writeErr && roInfo.writeErr.code === 'EROFS',
      JSON.stringify(roInfo)
    );
    await roPage.close();

    // ---------- 8. Recoverable Trash: trash and restore ----------
    const trashRoundTrip = await ed(async (r) => {
      await window.__app.closeNotebooksUnder(r);
      await window.api.trash(r);
      const listedWhileTrashed = (await window.api.list('')).notebooks.map((n) => n.path);
      const items = await window.api.listTrash();
      if (items.length !== 1) return { listedWhileTrashed, items };
      const restored = await window.api.restoreTrash(items[0].id);
      const listedAfterRestore = (await window.api.list('')).notebooks.map((n) => n.path);
      return { listedWhileTrashed, items, restored, listedAfterRestore };
    }, rel);
    check(
      'trash: notebook moves to hidden .trash/ and restores cleanly',
      !trashRoundTrip.listedWhileTrashed.includes(rel)
        && trashRoundTrip.items.length === 1
        && trashRoundTrip.restored === rel
        && trashRoundTrip.listedAfterRestore.includes(rel),
      JSON.stringify(trashRoundTrip)
    );

    // ---------- 8b. Pins and overlay refresh in finally when editor construction/mount throws ----------
    const pinCleanup = await ed(async (r) => {
      const app = window.__app;
      await app.closeNotebooksUnder(r);
      const origMakeTab = app.makeTab;
      const origUpdateTabs = app.updateTabs;
      const origRevoke = URL.revokeObjectURL;
      let updateTabsCalls = 0;
      const revoked = [];
      app.makeTab = () => { throw new Error('injected editor failure'); };
      app.updateTabs = function (...args) {
        updateTabsCalls++;
        return origUpdateTabs.apply(this, args);
      };
      URL.revokeObjectURL = function (u) {
        revoked.push(u);
        return origRevoke.call(this, u);
      };
      let threw = false;
      try {
        await app.openNotebook(r);
      } catch (err) {
        threw = /injected editor failure/.test(String(err && err.message || err));
      } finally {
        app.makeTab = origMakeTab;
        app.updateTabs = origUpdateTabs;
        URL.revokeObjectURL = origRevoke;
      }
      return {
        threw,
        updateTabsCalls,
        revokedCount: revoked.length,
        openingSize: app.opening.size,
        overlayCount: document.querySelectorAll('.loading-overlay').length,
        editorsCount: app.editors.length,
      };
    }, rel);
    check(
      'pins: failed editor construction/mount still refreshes pins and removes loading overlay',
      pinCleanup.threw
        && pinCleanup.updateTabsCalls >= 1
        && pinCleanup.revokedCount >= 1
        && pinCleanup.openingSize === 0
        && pinCleanup.overlayCount === 0
        && pinCleanup.editorsCount === 0,
      JSON.stringify(pinCleanup)
    );

    // ---------- 9. No console errors (page errors checked by finish(errors)) ----------
    check('errors: zero console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  finish(errors, { ignore: /^$/ });
})().catch((err) => { console.error(err); process.exit(2); });
