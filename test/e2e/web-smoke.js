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
const { fork } = require('child_process');
const { once } = require('events');
const { arrayBuffer } = require('stream/consumers');
const { chromium } = require('playwright-core');
const { PDFDocument } = require('pdf-lib');
const { check, errors, finish } = require('./harness/report');
const { at } = require('./harness/page');
const { exitsWithRunner } = require('./harness/orphan-check');
const { build } = require('../../scripts/build');
const { FakeDriveApi } = require('../fake-drive-api');
const { DriveRemote } = require('../../src/core/drive');

async function readDownloadedPdf(download) {
  if (!download) return { pageCount: 0, text: '' };
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await arrayBuffer(await download.createReadStream()));
  const task = pdfjs.getDocument({ data, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    const content = await (await pdf.getPage(1)).getTextContent();
    return { pageCount: pdf.numPages, text: content.items.map((item) => item.str).join(' ') };
  } finally {
    await task.destroy();
  }
}

const DIST_WEB = path.resolve(__dirname, '..', '..', 'dist-web');
const WEB_PATH = '/studynotes/';
// File names the static server answers with changed bytes (OCR model check).
const changedFiles = new Set();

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
  '.txt': 'text/plain; charset=utf-8',
};

// Serve the build under the same path as the Pages site.
function startStaticServer(rootDir, { onRequest } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/away.html') {
        const html = Buffer.from('<!doctype html><html><head><link rel="icon" href="data:,"><title>Away</title></head><body>Away</body></html>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': html.length });
        res.end(html);
        return;
      }
      if (!urlPath.startsWith(WEB_PATH)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel = urlPath.slice(WEB_PATH.length) || 'index.html';
      onRequest?.(rel);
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
        if (changedFiles.has(path.basename(abs))) {
          // (a changed gzip time stamp: same size, still unpacks to the same
          // model, so Tesseract would load it; only the digest can tell)
          const body = fs.readFileSync(abs);
          body[4] ^= 1;
          res.end(body);
          return;
        }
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
async function serveChromium() {
  const custom = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || process.env.CHROME_BIN;
  const base = { headless: true, ignoreDefaultArgs: ['--disable-back-forward-cache'] };
  const attempts = custom
    ? [{ ...base, executablePath: custom }]
    : [base, { ...base, channel: 'chrome' }, { ...base, channel: 'msedge' }];
  let lastErr;
  for (const opts of attempts) {
    try {
      return await chromium.launchServer(opts);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function launchChromium() {
  const driver = fork(__filename, ['--chromium-driver'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const exited = once(driver, 'exit');
  const close = async () => {
    if (driver.connected) driver.disconnect();
    await exited;
  };
  try {
    const [endpoint] = await Promise.race([
      once(driver, 'message', { signal: AbortSignal.timeout(60000) }),
      exited.then(() => { throw new Error('Chromium driver exited during launch'); }),
    ]);
    return { browser: await chromium.connect(endpoint), close };
  } catch (err) {
    await close();
    throw err;
  }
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

// Google Identity Services stand-in: hands out one fixed token per request.
const FAKE_TOKEN = 'fake-web-access-token';
const FAKE_GIS = `(() => {
  window.__gis = { requests: [] };
  window.google = { accounts: { oauth2: { initTokenClient(cfg) {
    window.__gis.config = { client_id: cfg.client_id, scope: cfg.scope };
    return { requestAccessToken(opts) {
      window.__gis.requests.push(opts || {});
      setTimeout(() => cfg.callback({ access_token: ${JSON.stringify(FAKE_TOKEN)}, expires_in: 3600, scope: cfg.scope, token_type: 'Bearer' }), 10);
    } };
  } } } };
})();`;
// FakeDriveApi reads these request headers by their canonical spelling.
const DRIVE_HEADERS = { 'content-type': 'Content-Type', 'content-range': 'Content-Range', 'x-upload-content-length': 'X-Upload-Content-Length', 'x-upload-content-type': 'X-Upload-Content-Type', authorization: 'Authorization' };

// A second web build with a fake client id, served from its own origin. The
// GIS script and the Drive API are answered by route interception, so the
// page's real CSP, CORS handling and fetch code run unchanged.
async function driveSyncSection(browser, tmp) {
  const clientId = 'fake-web-client.apps.googleusercontent.com';
  const dist = path.join(tmp, 'dist-web-sync');
  await build({ web: true, outDir: dist, googleClientId: clientId });
  const { server, url } = await startStaticServer(dist);
  const drive = new FakeDriveApi();
  let gisLoads = 0;
  const unauthorized = [];
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  try {
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    await context.route('https://accounts.google.com/**', (route) => {
      if (new URL(route.request().url()).pathname !== '/gsi/client') return route.abort();
      gisLoads++;
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_GIS });
    });
    await context.route('https://www.googleapis.com/**', async (route) => {
      const req = route.request();
      const cors = {
        'access-control-allow-origin': url,
        'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE',
        'access-control-allow-headers': 'authorization, content-type, content-range, x-upload-content-length, x-upload-content-type',
        'access-control-expose-headers': 'location, range',
      };
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const headers = {};
      for (const [k, v] of Object.entries(req.headers())) headers[DRIVE_HEADERS[k] || k] = v;
      if (headers.Authorization !== `Bearer ${FAKE_TOKEN}`) {
        unauthorized.push(`${req.method()} ${req.url()}`);
        return route.fulfill({ status: 401, headers: cors, contentType: 'application/json', body: '{"error":{"message":"no token"}}' });
      }
      const res = await drive.fetch(req.url(), { method: req.method(), headers, body: req.postDataBuffer() || undefined });
      const out = { ...cors };
      res.headers.forEach((v, k) => { out[k] = v; });
      return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
    });

    await page.goto(url + WEB_PATH, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });
    const agree = page.locator('.modal-actions .btn-primary', { hasText: 'Accept and continue' });
    if (await agree.isVisible().catch(() => false)) {
      await agree.click();
      await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
    }
    const boot = await page.evaluate(() => ({
      driveSync: window.__app.info.capabilities.driveSync,
      cloudBtn: !!document.querySelector('.cloud-btn'),
      gis: !!window.google,
    }));
    check('drive: with a client id the sync UI shows and Google loads only on sign-in',
      boot.driveSync === true && boot.cloudBtn && !boot.gis && gisLoads === 0, JSON.stringify({ ...boot, gisLoads }));

    const rel = await page.evaluate(async () => {
      const r = await window.api.createNotebook('', { title: 'Synced in Browser', paper: 'lined', pageCount: 1 });
      const nb = await window.api.readNotebook(r);
      await window.api.writePage(r, nb.pages[0].id, { strokes: [], items: [], texts: [{ id: 't1', x: 20, y: 20, w: 200, h: 30, text: 'Hello Drive' }] });
      window.__app.showSettings('sync');
      return r;
    });
    await page.locator('.drive-field button', { hasText: 'Sign in with Google' }).click();
    await page.locator('.drive-account', { hasText: 'student@example.com' }).waitFor({ timeout: 10000 });
    const signIn = await page.evaluate(() => ({ config: window.__gis.config, requests: window.__gis.requests, advanced: !!document.querySelector('.own-client') }));
    check('drive: sign-in through GIS asks for drive.file only and shows the Drive account',
      gisLoads === 1 && signIn.config.client_id === clientId && signIn.config.scope === 'https://www.googleapis.com/auth/drive.file'
        && signIn.requests.length === 1 && signIn.requests[0].prompt === 'select_account' && !signIn.advanced,
      JSON.stringify(signIn));

    await page.locator('.drive-field button', { hasText: 'Sync now' }).click();
    await page.waitForFunction(() => /^Synced /.test((document.querySelector('.cloud-label') || {}).textContent || ''), null, { timeout: 15000 })
      .catch(() => {});
    const uploaded = drive.byPath(`${rel}/notebook.json`);
    const folders = drive.live().filter((f) => f.mimeType === 'application/vnd.google-apps.folder').map((f) => drive.folderPath(f.id));
    const pageFile = drive.live().find((f) => (drive.pathOf(f) || '').startsWith(`${rel}/pages/`));
    check('drive: Sync now uploads the notebook into the desktop folder layout, without PDF/ or Backups/',
      !!uploaded && !!pageFile && /Hello Drive/.test(pageFile.bytes.toString())
        && folders.includes(`StudyNotes Library/Sync data (do not edit)/${rel}`)
        && !folders.some((f) => /\/(PDF|Backups)$/.test(f)),
      JSON.stringify(folders));

    // Another device adds a notebook on Drive; the next sync brings it in.
    const other = new DriveRemote({ auth: { getAccessToken: async () => FAKE_TOKEN }, fetch: drive.fetch, state: {}, sleep: async () => {} });
    for (const f of drive.live().filter((x) => (drive.pathOf(x) || '').startsWith(rel + '/'))) {
      await other.upload('From Desktop/' + drive.pathOf(f).slice(rel.length + 1), f.bytes);
    }
    const second = await page.evaluate(async () => {
      const summary = await window.api.cloudSync();
      const listed = (await window.api.list('')).notebooks.map((n) => n.path).sort();
      const nb = await window.api.readNotebook('From Desktop');
      const pages = await window.api.readPages('From Desktop');
      // (the automatic first sync may have fetched it already: check the result, not the count)
      return { errors: summary && summary.errors, listed, text: pages[nb.pages[0].id].texts[0].text };
    });
    check('drive: a notebook from another device arrives with its pages',
      !!second.errors && second.errors.length === 0 && second.listed.includes('From Desktop') && second.text === 'Hello Drive',
      JSON.stringify(second));

    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    check('drive: no token in local or session storage and every Drive request carried the token',
      !stored.includes(FAKE_TOKEN) && unauthorized.length === 0, JSON.stringify({ stored, unauthorized }));
    check('drive: zero console errors (CSP allows GIS and the Drive API)', consoleErrors.length === 0, JSON.stringify(consoleErrors));
  } finally {
    await context.close();
    await new Promise((r) => server.close(r));
  }
}

if (process.argv[2] === '--chromium-driver') {
  // The IPC channel closes even when the runner is hard-killed. Exiting
  // here runs Playwright's process-tree cleanup for any launched Chromium.
  process.on('disconnect', () => process.exit(0));
  serveChromium().then((server) => process.send(server.wsEndpoint()));
} else if (process.argv[2]) {
  launchChromium().then(async ({ browser }) => {
    const cdp = await browser.newBrowserCDPSession();
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    process.send({
      root: processInfo.find((p) => p.type === 'browser').id,
      children: processInfo.filter((p) => p.type !== 'browser').map((p) => p.id),
    });
  });
} else (async () => {
  if (!fs.existsSync(path.join(DIST_WEB, 'index.html'))) {
    console.error('dist-web/index.html not found – run `npm run build:web` first');
    process.exit(1);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-web-smoke-'));
  const samplePng = path.join(tmp, 'sample.png');
  fs.writeFileSync(samplePng, makePng(32, 24, [42, 120, 210, 255]));

  const bgAssetRequests = [];
  const { server, url } = await startStaticServer(DIST_WEB, {
    onRequest: (rel) => {
      if (rel === 'bg-worker.js' || rel.startsWith('models/') || rel.startsWith('ort/')) bgAssetRequests.push(rel);
    },
  });
  let session;
  try {
    check('cleanup: Chromium exits when the test runner is killed', await exitsWithRunner(__filename, tmp));
    session = await launchChromium();
    const { browser } = session;
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await context.newPage();
    const consoleErrors = [];
    let bgWorkerStarts = 0;
    page.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
    page.on('worker', (w) => { if (/bg-worker\.js/.test(w.url())) bgWorkerStarts++; });

    const ed = (fn, arg) => page.evaluate(fn, arg);
    const pageData = () => ed(() => { const e = window.__app.active; return e.pageData(e.pages[0].id); });

    // ---------- 1. Boot in plain Chromium ----------
    await page.goto(url + WEB_PATH, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });

    // Accept the Welcome agreement modal on first load.
    const agreeBtn = page.locator('.modal-actions .btn-primary', { hasText: 'Accept and continue' });
    const showedAgreement = await agreeBtn.isVisible().catch(() => false);
    if (showedAgreement) {
      await agreeBtn.click();
      await page.waitForSelector('.modal-backdrop', { state: 'detached', timeout: 10000 });
    }
    check('boot: web app loads in Chromium and accepts agreement', showedAgreement);
    const fresh = await ed(() => ({ smoothInk: window.__app.settings.smoothInk, sidebarHidden: window.__app.settings.sidebarHidden }));
    check('settings: a new user has smooth handwriting on and the page list shown on a wide screen',
      fresh.smoothInk === true && fresh.sidebarHidden === false, JSON.stringify(fresh));

    const bootInfo = await ed(() => ({
      caps: window.__app.info.capabilities,
      pro: window.__app.info.pro,
      platform: window.__app.info.platform,
    }));
    check(
      'boot: only background removal is on and Pro defaults to locked (no key)',
      bootInfo.platform === 'web'
        && bootInfo.caps.bgRemove === true
        && Object.entries(bootInfo.caps).every(([k, v]) => k === 'bgRemove' || v === false)
        && bootInfo.pro && bootInfo.pro.pro === false && bootInfo.pro.reason === 'no key',
      JSON.stringify(bootInfo)
    );
    const noSyncUi = await ed(() => ({
      cloudBtn: !!document.querySelector('.cloud-btn'),
      gis: !!document.querySelector('script[src*="accounts.google.com"]'),
      csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]').content,
    }));
    check('drive: without a client id the sync UI is hidden and Google is not allowed or loaded',
      !noSyncUi.cloudBtn && !noSyncUi.gis && !/google/.test(noSyncUi.csp), JSON.stringify(noSyncUi));
    await ed(() => window.__app.showSettings('about'));
    check('about: the browser test version explains where notebooks are saved',
      await page.getByText('Test version of StudyNotes for the browser. Notebooks are saved in this browser.', { exact: true }).isVisible());
    const noticesText = await ed(() => window.api.notices());
    check('about: window.api.notices() returns the third-party notices text',
      /ONNX Runtime/.test(noticesText) && /ISNet/.test(noticesText),
      `length=${noticesText.length}`);
    await page.getByRole('button', { name: 'Done', exact: true }).click();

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
    const search = await ed(async () => {
      await window.__app.active.flush();
      return window.api.search('BUILD').catch((err) => err.message);
    });
    check('search: finds a word typed in the notebook', Array.isArray(search) && search.some((nb) =>
      nb.path === rel && nb.hits.some((hit) => hit.pageIndex === 0 && hit.source === 'note' && hit.snippet.includes('web build'))
    ), JSON.stringify(search));
    const spelling = await ed(() => window.api.ocrSpell([{
      text: 'fhe tenant pays',
      words: [{ text: 'fhe' }, { text: 'tenant' }, { text: 'pays' }],
    }]).catch((err) => err.message));
    check('spell: corrects OCR text and its word entries', spelling.lines?.[0]?.text === 'the tenant pays'
      && spelling.lines[0].words[0].text === 'the', JSON.stringify(spelling));

    // ---------- 4b. Text recognition in the page (browser workers) = desktop (Node workers) ----------
    const ocrStatus = await ed(() => window.api.ocrStatus());
    check('ocr: the bundled models pass their check in the page', ocrStatus.installed === true &&
      ocrStatus.langs.join() === 'eng,deu,rus' && ocrStatus.workers >= 1, JSON.stringify(ocrStatus));
    // The reference image of the desktop OCR tests plus one rendered line set
    // per language (the texts of test/e2e/ocr-bench.js), read at the same time.
    const ocrCases = [
      { name: 'reference v17-h-body.png', langs: ['deu', 'eng', 'rus'], png: [...fs.readFileSync(path.join(__dirname, '..', 'golden', 'ocr', 'v17-h-body.png'))],
        want: ['Wo lässt sich an den Diagrammen die Spannung ablesen?'] },
      { name: 'de', langs: ['deu'], want: ['Der Mieter zahlt die Kaution für die Wohnung', 'in drei gleichen Raten bis zum Monatsende.'] },
      { name: 'en', langs: ['eng'], want: ['The tenant agrees to pay the monthly rent', 'before the third working day of each month.'] },
      { name: 'ru', langs: ['rus'], want: ['Арендатор обязуется вносить плату вовремя', 'и бережно относиться к мебели в квартире.'] },
    ];
    const webOcr = await ed(async (cases) => {
      await document.fonts.load('400 39px "SN Sans"');
      const render = async (lines) => {
        const cv = document.createElement('canvas');
        cv.width = 1560; cv.height = 70 + lines.length * 84;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = '#1b1b1b'; ctx.font = '400 39px "SN Sans"';
        lines.forEach((t, k) => ctx.fillText(t, 60, 90 + k * 84));
        const blob = await new Promise((res) => cv.toBlob(res, 'image/png'));
        return new Uint8Array(await blob.arrayBuffer());
      };
      const started = performance.now();
      const out = await Promise.all(cases.map(async (c) => {
        const png = c.png ? Uint8Array.from(c.png) : await render(c.want);
        try {
          const lines = await window.api.ocrRecognize(png, c.langs);
          return { png: [...png], lines };
        } catch (err) {
          return { png: [...png], error: String(err && err.message || err) };
        }
      }));
      return { out, ms: Math.round(performance.now() - started), workers: (await window.api.ocrStatus()).workers };
    }, ocrCases);
    console.log(`  (page OCR: ${ocrCases.length} images in ${webOcr.ms} ms on up to ${webOcr.workers} browser workers)`);
    const { Ocr } = require('../../src/main/ocr');
    const nodeOcr = new Ocr({ bundledDir: path.join(__dirname, '..', '..', 'assets', 'ocr'), maxWorkers: 1 });
    try {
      for (const [k, c] of ocrCases.entries()) {
        const got = webOcr.out[k];
        const texts = (got.lines || []).map((l) => l.text);
        check(`ocr: the page reads ${c.name}`, !got.error && JSON.stringify(texts) === JSON.stringify(c.want), got.error || JSON.stringify(texts));
        let desktop;
        try {
          desktop = await nodeOcr.recognize(Uint8Array.from(got.png), c.langs);
        } catch (err) {
          desktop = String(err && err.message || err);
        }
        // Same image, same models: text, confidences, boxes and baselines match exactly.
        const same = !got.error && JSON.stringify(got.lines) === JSON.stringify(desktop);
        check(`ocr: ${c.name} gives identical lines, words and boxes on the browser and the desktop engine`, same,
          same ? `${desktop.length} lines, ${desktop.reduce((n, l) => n + l.words.length, 0)} words`
            : JSON.stringify({ web: got.lines && got.lines[0], desktop: Array.isArray(desktop) ? desktop[0] : desktop }));
      }
    } finally {
      await nodeOcr.stop();
    }
    // The page checked the English model above; a reader that now fetches a
    // changed copy must refuse it, not read with it. Fixed again, it recovers.
    const { OCR_DATA_ERROR } = require('../../src/shared/ocr-errors');
    const enPng = webOcr.out[2].png;
    changedFiles.add('eng.traineddata.gz');
    const changedModel = await ed((png) => window.api.ocrRecognize(Uint8Array.from(png), ['eng', 'rus'])
      .then((lines) => ({ lines }), (err) => ({ error: String(err && err.message || err) })), enPng);
    check('ocr: a reader that fetches a changed model refuses it with the data error',
      changedModel.error === OCR_DATA_ERROR, JSON.stringify(changedModel).slice(0, 200));
    changedFiles.clear();
    const recovered = await ed(async (png) => {
      const st = await window.api.ocrStatus();
      const lines = await window.api.ocrRecognize(Uint8Array.from(png), ['eng', 'rus']).catch((err) => String(err && err.message || err));
      return { installed: st.installed, texts: Array.isArray(lines) ? lines.map((l) => l.text) : lines };
    }, enPng);
    check('ocr: after the failed start the models are checked again and recognition works',
      recovered.installed && JSON.stringify(recovered.texts) === JSON.stringify(ocrCases[2].want), JSON.stringify(recovered));

    // ---------- 5. Add a picture via the browser file picker & Pro gate for background removal ----------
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

    // Clicking Remove background without Pro shows the Pro prompt and does not start the worker.
    await ed(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
    const removeBgBtn = page.locator('.sel-toolbar button', { hasText: 'Remove background' });
    await removeBgBtn.waitFor({ state: 'visible', timeout: 5000 });
    await removeBgBtn.click();
    const proToast = page.locator('.toast', { hasText: /Remove background – part of StudyNotes Pro/ });
    const proPromptShown = await proToast.waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false);
    await page.waitForTimeout(200);
    check(
      'bgremove: clicking Remove background without Pro shows the Pro prompt and does not start the worker',
      proPromptShown && bgWorkerStarts === 0 && bgAssetRequests.length === 0,
      JSON.stringify({ proPromptShown, bgWorkerStarts, bgAssetRequests })
    );
    await page.keyboard.press('Escape');
    await ed(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));

    // ---------- 5b. Background removal in a browser worker = desktop (onnxruntime-node) ----------
    {
      const bg = require('../../src/main/bgremove');
      const { BG_MODEL } = require('../../src/shared/bg-mask');
      // A coloured subject on a plain background, drawn in the page.
      const makePicture = () => ed(async () => {
        const cv = document.createElement('canvas');
        cv.width = 320; cv.height = 240;
        const ctx = cv.getContext('2d');
        ctx.fillStyle = '#e9eef4'; ctx.fillRect(0, 0, 320, 240);
        const grad = ctx.createRadialGradient(140, 100, 10, 160, 120, 80);
        grad.addColorStop(0, '#ffb347'); grad.addColorStop(1, '#d2561e');
        ctx.fillStyle = grad;
        ctx.beginPath(); ctx.arc(160, 120, 75, 0, Math.PI * 2); ctx.fill();
        ctx.lineWidth = 4; ctx.strokeStyle = '#3a2a20'; ctx.stroke();
        const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
        return [...new Uint8Array(await blob.arrayBuffer())];
      });
      const removeInPage = (png) => ed(async (bytes) => {
        const t0 = performance.now();
        try {
          const out = await window.api.removeBackground(Uint8Array.from(bytes));
          return { png: [...out], ms: Math.round(performance.now() - t0) };
        } catch (err) {
          return { error: String(err && err.message || err) };
        }
      }, png);
      const picture = await makePicture();

      // Unreadable input fails during decode without downloading the model.
      const badInput = await removeInPage([1, 2, 3]);
      check('bgremove: unreadable image bytes fail before fetching the model',
        !!badInput.error && !bgAssetRequests.some((r) => r.startsWith('models/')),
        JSON.stringify({ badInput, bgAssetRequests }));

      // A damaged model is refused before it reaches the runtime ...
      changedFiles.add(BG_MODEL.file);
      const refused = await removeInPage(picture);
      changedFiles.clear();
      check('bgremove: a damaged model file is refused by its SHA-256 check',
        /model is missing or damaged/.test(refused.error || ''), JSON.stringify(refused).slice(0, 200));

      // ... and the next request checks the file again and works.
      const web = await removeInPage(picture);
      check('bgremove: the page removes the background (onnxruntime-web, WebAssembly)', !web.error && web.png?.length > 8, web.error);
      if (!web.error) {
        console.log(`  (page background removal 320x240: ${web.ms} ms)`);
        const webImg = bg.decodePNG(Buffer.from(web.png));
        const src = bg.decodePNG(Buffer.from(picture));
        const alphaAt = (img, x, y) => img.data[(y * img.width + x) * 4 + 3];
        const meanAlpha = (img, x0, y0, x1, y1) => {
          let s = 0, n = 0;
          for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { s += alphaAt(img, x, y); n++; }
          return s / n;
        };
        const corners = [[0, 0], [300, 0], [0, 220], [300, 220]].map(([x, y]) => meanAlpha(webImg, x, y, x + 20, y + 20));
        const centre = meanAlpha(webImg, 150, 110, 170, 130);
        check('bgremove: corners transparent, subject opaque, same size',
          webImg.width === 320 && webImg.height === 240 && corners.every((a) => a < 10) && centre > 245,
          JSON.stringify({ size: [webImg.width, webImg.height], corners, centre }));
        const c = (120 * 320 + 160) * 4;
        check('bgremove: subject keeps its colours',
          [0, 1, 2].every((k) => webImg.data[c + k] === src.data[c + k]), JSON.stringify([...webImg.data.subarray(c, c + 4)]));

        // The desktop engine on the same picture: the masks agree within a small tolerance.
        const desktop = bg.decodePNG(await bg.removeBackground(Buffer.from(picture)));
        await bg.dispose();
        let sum = 0, max = 0, over = 0;
        for (let i = 3; i < webImg.data.length; i += 4) {
          const d = Math.abs(webImg.data[i] - desktop.data[i]);
          sum += d; if (d > max) max = d; if (d > 8) over++;
        }
        const n = webImg.data.length / 4;
        const meanDiff = sum / n;
        check('bgremove: page and desktop masks agree (mean |Δalpha| < 1, under 0.5 % of pixels off by more than 8)',
          meanDiff < 1 && over / n < 0.005, JSON.stringify({ meanDiff: +meanDiff.toFixed(3), max, over }));
      }
    }

    // ---------- 6. Flush, reload, and verify persistence ----------
    await ed(() => window.__app.active.flush());
    const [download, exportName] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }).catch(() => null),
      ed((r) => window.api.exportPdf(r, null), rel).catch((err) => err.message),
    ]);
    const exportedPdf = await readDownloadedPdf(download);
    check('export: downloads a readable PDF with both notebook pages',
      exportName === 'Web Smoke.pdf' && download?.suggestedFilename() === exportName && exportedPdf.pageCount === 2,
      exportName
    );
    check('export: downloaded PDF contains the typed text', /Hello from web build/.test(exportedPdf.text), exportedPdf.text);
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

    // ---------- 6b. Reloading right after drawing does not lose anything ----------
    const lastRel = await ed(async () => {
      const r = await window.api.createNotebook('', { title: 'Quick Reload', paper: 'blank', pageCount: 3 });
      await window.__app.openNotebook(r);
      return r;
    });
    await page.waitForFunction(() => window.__app.active?.rel && window.__app.active.viewer.views.size > 0);
    await page.waitForTimeout(300);
    await page.keyboard.press('p');
    const [qx, qy] = await at(ed, 100, 100);
    await page.mouse.move(qx, qy);
    await page.mouse.down();
    await page.mouse.move(qx + 120, qy + 40, { steps: 10 });
    await page.mouse.up();
    // Leave with a save running and two more pages not saved yet.
    let askedType = 'none';
    const onDialog = (d) => { askedType = d.type(); d.accept(); };
    page.on('dialog', onDialog);
    await Promise.all([
      page.waitForEvent('load'),
      ed(() => {
        const e = window.__app.active;
        e.save();
        for (const p of e.pages.slice(1)) {
          e.addStrokes(p.id, [{ id: `late-${p.id}`, tool: 'pen', color: '#000000', size: 2, p: [10, 10, 0.5, 50, 50, 0.5] }]);
        }
        location.reload();
      }),
    ]);
    page.off('dialog', onDialog);
    await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });
    const keptStrokes = await ed(async (r) => {
      const nb = await window.api.readNotebook(r);
      const pages = await window.api.readPages(r);
      return nb.pages.map((p) => pages[p.id]?.strokes.length || 0);
    }, lastRel);
    check('reload: leaving right after drawing saves every page without asking',
      askedType === 'none' && keptStrokes.join() === '1,1,1', JSON.stringify({ askedType, keptStrokes }));

    // ---------- 6c. Page operations and an open table cell survive an immediate reload ----------
    // Runs `change` on the saved, open notebook and reloads in the same task.
    const changeAndReload = async (change) => {
      await ed(async (r) => {
        await window.__app.openNotebook(r);
        await window.__app.active.flush();
      }, lastRel);
      await Promise.all([page.waitForEvent('load'), ed(change)]);
      await page.waitForFunction(() => document.querySelector('.library') && window.__app && window.__app.info, null, { timeout: 30000 });
      return ed((r) => window.api.readNotebook(r), lastRel);
    };
    let stored = await changeAndReload(() => {
      const e = window.__app.active;
      e.insertPage(0, 'blank');
      sessionStorage.setItem('afterPageOp', e.saveEl.dataset.state);
      location.reload();
    });
    const afterPageOp = await ed(() => sessionStorage.getItem('afterPageOp'));
    check('reload: a page added just before leaving is kept', stored.pages.length === 4, `${stored.pages.length} pages`);
    check('save indicator: a page operation shows unsaved changes', afterPageOp === 'dirty', afterPageOp);

    const [firstId, secondId] = stored.pages.map((p) => p.id);
    stored = await changeAndReload(() => {
      const e = window.__app.active;
      e.toggleBookmark(0);
      e.deletePage(1);
      location.reload();
    });
    check('reload: a bookmark and a deleted page are kept',
      stored.pages.length === 3 && stored.pages[0].id === firstId && !!stored.pages[0].bm && !stored.pages.some((p) => p.id === secondId),
      JSON.stringify(stored.pages.map((p) => [p.id, p.bm || 0])));

    await ed(async (r) => {
      await window.__app.openNotebook(r);
      const e = window.__app.active;
      const table = e.makeTable([[{ t: '' }, { t: '' }]], { index: 0, x: 250, y: 250 });
      e.tools.placeObjects(0, { items: [table] });
      e.tools.clearSelection(true);
    }, lastRel);
    await page.waitForSelector('.item td[data-r="0"][data-c="0"]');
    await changeAndReload(async () => {
      const e = window.__app.active;
      const pageId = e.pages[0].id;
      e.editCell(pageId, e.pageData(pageId).items[0].id, 0, 0);
      document.execCommand('insertText', false, 'Typed in a cell');
      location.reload();
    });
    const cellText = await ed(async (r) => {
      const nb = await window.api.readNotebook(r);
      return (await window.api.readPages(r))[nb.pages[0].id]?.items?.[0]?.cells[0][0].t;
    }, lastRel);
    check('reload: text in a table cell still being edited is kept', cellText === 'Typed in a cell', JSON.stringify(cellText));

    // ---------- 6d. The editor menu has no doubled or dangling dividers ----------
    const menuShape = await ed(async (r) => {
      await window.__app.openNotebook(r);
      const e = window.__app.active;
      e.moreMenu(e.el);
      const shape = [...document.querySelector('.menu').children].map((el) => (el.classList.contains('menu-sep') ? '|' : '-')).join('');
      document.body.click();
      document.querySelector('.menu')?.remove();
      return shape;
    }, lastRel);
    check('menu: no divider is doubled or at an end of the editor menu', menuShape.includes('|') && !/^\||\|\||\|$/.test(menuShape), menuShape);

    // ---------- 6e. Real drop events import PDFs, into the library and into a notebook ----------
    const dropPdf = await PDFDocument.create();
    dropPdf.addPage([300, 400]);
    const dropBytes = [...await dropPdf.save()];
    const dropOn = (selector, name) => ed(({ selector, name, bytes }) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      const el = selector === 'viewer' ? window.__app.active.viewerHost : document.querySelector(selector);
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    }, { selector, name, bytes: dropBytes });
    await dropOn('viewer', 'Dropped pages.pdf');
    await page.locator('.modal-actions .btn-primary', { hasText: 'Insert' }).click({ timeout: 10000 }).catch(() => {});
    const droppedIntoNotebook = await page.waitForFunction(() => window.__app.active.pages.length === 4, null, { timeout: 10000 })
      .then(() => true, () => false);
    check('drop: a PDF dropped on a notebook adds its page', droppedIntoNotebook);
    await ed(async () => {
      await window.__app.active.flush();
      await window.__app.closeEditor(window.__app.active);
    });
    await dropOn('.library', 'Dropped notebook.pdf');
    // An imported notebook opens; wait for it before removing its files.
    const droppedIntoLibrary = await page.waitForFunction(() =>
      /Dropped notebook/.test(window.__app.active?.rel) && window.__app.active.viewer.views.size > 0, null, { timeout: 10000 })
      .then(() => true, () => false);
    check('drop: a PDF dropped on the library becomes a notebook', droppedIntoLibrary);
    if (droppedIntoLibrary) {
      await page.waitForTimeout(1500);
      await ed(async () => {
        const { rel: dropped } = window.__app.active;
        await window.__app.closeNotebooksUnder(dropped);
        await window.api.trash(dropped);
      });
    }

    await ed(async (r) => { await window.__app.closeNotebooksUnder(r); await window.api.trash(r); await window.api.emptyTrash(); await window.__app.openNotebook((await window.api.list('')).notebooks[0].path); }, lastRel);
    await page.waitForFunction(() => window.__app.active && window.__app.active.viewer.views.size > 0);

    // ---------- 7. Multi-tab lock: second tab shows notice and never writes ----------
    const page2 = await context.newPage();
    page2.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    await page2.goto(url + WEB_PATH, { waitUntil: 'load' });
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
    await ed(async () => {
      const e = window.__app.active;
      const pageId = e.pages[0].id;
      const before = e.pageData(pageId);
      const heading = { ...before.texts[0], html: '<span data-heading="1">Hello from web build</span>' };
      e.commit(pageId, before, { ...before, texts: [heading] });
      await e.flush();
    });
    const pdf = await PDFDocument.create();
    pdf.addPage([300, 400]).drawText('Original imported content');
    pdf.addPage([400, 500]);
    // Import the files without running the editor's page preparation step.
    const pdfChooser = page.waitForEvent('filechooser');
    const imports = ed(() => window.api.importDialog(''));
    await (await pdfChooser).setFiles([
      { name: 'Interrupted.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) },
      { name: 'Unreadable.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Incomplete PDF') },
    ]);
    const [interrupted, unreadable] = await imports;

    const roPage = await context.newPage();
    roPage.on('pageerror', (err) => errors.push(String(err && err.stack || err)));
    await roPage.addInitScript(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    });
    await roPage.goto(url + WEB_PATH, { waitUntil: 'load' });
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

    // Open a notebook in read-only mode: view-only saves stay quiet, editing is visibly disabled,
    // attempting an edit shows a clear message without mutating, and closing the tab always succeeds.
    await roPage.evaluate((r) => window.__app.openNotebook(r), rel);
    await roPage.waitForFunction(() => window.__app.active && window.__app.active.viewer && window.__app.active.viewer.views.size > 0, null, { timeout: 15000 });
    await roPage.evaluate(() => {
      const e = window.__app.active;
      e.viewer.zoomTo(1.25);
      e.viewer.scrollToPage(1);
    });
    await roPage.waitForTimeout(650);
    const roEditorState = await roPage.evaluate(() => {
      const e = window.__app.active;
      const errToasts = [...document.querySelectorAll('.toast.error')].map((t) => t.textContent);
      const editTools = ['select', 'lasso', 'pen', 'hl', 'eraser', 'text', 'shape'];
      const disabledTools = editTools.every((tool) => {
        const b = e.el.querySelector(`.tool-btn[data-tool="${tool}"]`);
        return !!b && b.disabled === true;
      });
      return {
        hasReadOnlyClass: e.el.classList.contains('read-only'),
        hasReadOnlyBadge: !!e.el.querySelector('.readonly-pill'),
        activeTool: e.toolState.tool,
        disabledTools,
        errToasts,
        strokesBefore: e.pageData(e.pages[0].id).strokes.length,
      };
    });
    check(
      'no-locks: read-only editor disables editing tools, shows read-only state, and skips view-only saves quietly',
      roEditorState.hasReadOnlyClass
        && roEditorState.hasReadOnlyBadge
        && roEditorState.activeTool === 'hand'
        && roEditorState.disabledTools
        && roEditorState.errToasts.length === 0,
      JSON.stringify(roEditorState)
    );

    // Attempting an edit via keyboard shortcut or API must stay blocked with a clear message.
    await roPage.keyboard.press('p');
    await roPage.waitForTimeout(100);
    const roAfterEditAttempt = await roPage.evaluate(async () => {
      const e = window.__app.active;
      const pid = e.pages[0].id;
      const strokesBefore = e.pageData(pid).strokes.length;
      e.addStroke(pid, { id: 'ro-s', t: 'pen', c: '#000', s: 2, p: [0, 0, 0.5, 10, 10, 0.5] });
      const strokesAfter = e.pageData(pid).strokes.length;
      let pageWriteErr = null;
      try {
        await window.api.writePage(e.rel, pid, { strokes: [{ id: 'ro-s2', t: 'pen', c: '#000', s: 2, p: [0, 0, 0.5, 5, 5, 0.5] }], texts: [], items: [] });
      } catch (err) {
        pageWriteErr = err && err.code;
      }
      const toasts = [...document.querySelectorAll('.toast')].map((t) => t.textContent);
      return {
        activeTool: e.toolState.tool,
        strokesUnchanged: strokesAfter === strokesBefore,
        pageWriteErr,
        toasts,
      };
    });
    check(
      'no-locks: edits stay impossible in read-only mode with a clear message',
      roAfterEditAttempt.activeTool === 'hand'
        && roAfterEditAttempt.strokesUnchanged
        && roAfterEditAttempt.pageWriteErr === 'EROFS'
        && roAfterEditAttempt.toasts.some((t) => /read-only/i.test(t)),
      JSON.stringify(roAfterEditAttempt)
    );

    await roPage.evaluate(() => {
      const e = window.__app.active;
      e.viewer.scrollToPage(0);
      e.sidebar.setFilter('contents');
    });
    await roPage.locator('.contents-row', { hasText: 'Hello from web build' }).waitFor({ state: 'attached' });
    const roContents = await roPage.evaluate(async () => {
      const e = window.__app.active;
      const scrollToPage = e.viewer.scrollToPage;
      let navigated = false;
      e.viewer.scrollToPage = () => { navigated = true; };
      try {
        await e.sidebar.writeContents();
        return { disabled: e.sidebar.insertContents.disabled, navigated, pages: e.pages.length };
      } finally { e.viewer.scrollToPage = scrollToPage; }
    });
    check('no-locks: Contents disables insertion and a rejected insert does not navigate',
      roContents.disabled && !roContents.navigated && roContents.pages === 2, JSON.stringify(roContents));

    // Closing the notebook tab in read-only mode must always succeed cleanly.
    await roPage.locator('.tab .tab-close').click();
    await roPage.waitForFunction(() => window.__app.editors.length === 0 && window.__app.active === null, null, { timeout: 5000 }).catch(() => {});
    const roAfterClose = await roPage.evaluate(() => ({
      editorsCount: window.__app.editors.length,
      activeNull: window.__app.active === null,
      stuckToast: [...document.querySelectorAll('.toast.error')].map((t) => t.textContent).filter((t) => /stays open/i.test(t)),
    }));
    check(
      'no-locks: closing a notebook in read-only mode succeeds cleanly',
      roAfterClose.editorsCount === 0 && roAfterClose.activeNull && roAfterClose.stuckToast.length === 0,
      JSON.stringify(roAfterClose)
    );

    const roPdf = await roPage.evaluate(async (r) => {
      const app = window.__app;
      const editor = await app.openNotebook(r);
      const stored = await window.api.readNotebook(r);
      const result = {
        pages: editor?.pages.map((p) => [p.kind, p.pdfPage, p.w, p.h]),
        needsInit: stored.needsInit,
        storedPages: stored.pages.length,
      };
      return result;
    }, interrupted);
    check('no-locks: an interrupted import opens with PDF pages prepared in memory',
      JSON.stringify(roPdf.pages) === '[["pdf",1,300,400],["pdf",2,400,500]]' &&
      roPdf.needsInit && roPdf.storedPages === 0, JSON.stringify(roPdf));
    const [recoveredDownload] = await Promise.all([
      roPage.waitForEvent('download', { timeout: 10000 }).catch(() => null),
      roPage.evaluate(async () => {
        const editor = window.__app.active;
        await editor.exportPages([editor.pages[0].id]);
      }),
    ]);
    const recoveredPdf = await readDownloadedPdf(recoveredDownload);
    check('no-locks: exporting a recovered page preserves the original PDF content',
      recoveredPdf.pageCount === 1 && recoveredPdf.text === 'Original imported content', JSON.stringify(recoveredPdf));
    await roPage.evaluate(() => window.__app.closeEditor(window.__app.active));
    const unreadablePdf = await roPage.evaluate(async (r) => ({
      opened: !!await window.__app.openNotebook(r),
      messages: [...document.querySelectorAll('.toast.error')].map((el) => el.textContent),
    }), unreadable);
    check('no-locks: an unreadable interrupted import explains how to finish it',
      !unreadablePdf.opened && unreadablePdf.messages.some((m) => /finish.*writable session/i.test(m)) &&
      !unreadablePdf.messages.some((m) => /Text recognition data is missing/.test(m)),
      JSON.stringify(unreadablePdf));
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

    // ---------- 8c. Injected mount failure destroys the failed editor and leaves no global listeners ----------
    const mountRollback = await ed(async (r) => {
      const app = window.__app;
      await app.closeNotebooksUnder(r);

      const tracked = [];
      const origWinAdd = window.addEventListener;
      const origWinRem = window.removeEventListener;
      const origDocAdd = document.addEventListener;
      const origDocRem = document.removeEventListener;
      const keyOf = (scope, type, fn, opts) => ({
        scope,
        type,
        fn,
        capture: typeof opts === 'boolean' ? opts : !!(opts && opts.capture),
      });
      const recordAdd = (scope, type, fn, opts) => { tracked.push(keyOf(scope, type, fn, opts)); };
      const recordRem = (scope, type, fn, opts) => {
        const cap = typeof opts === 'boolean' ? opts : !!(opts && opts.capture);
        const idx = tracked.findIndex((x) => x.scope === scope && x.type === type && x.fn === fn && x.capture === cap);
        if (idx >= 0) tracked.splice(idx, 1);
      };
      window.addEventListener = function (type, fn, opts) { recordAdd('window', type, fn, opts); return origWinAdd.call(this, type, fn, opts); };
      window.removeEventListener = function (type, fn, opts) { recordRem('window', type, fn, opts); return origWinRem.call(this, type, fn, opts); };
      document.addEventListener = function (type, fn, opts) { recordAdd('document', type, fn, opts); return origDocAdd.call(this, type, fn, opts); };
      document.removeEventListener = function (type, fn, opts) { recordRem('document', type, fn, opts); return origDocRem.call(this, type, fn, opts); };

      const origMakeTab = app.makeTab;
      let failedEditor = null;
      let primaryErrMsg = '';
      let guardedErrMsg = '';
      try {
        // Case 1: editor.mount() throws — rollback must call editor.destroy() and leave zero listeners.
        app.makeTab = function (editor) {
          failedEditor = editor;
          editor.mount = () => { throw new Error('injected mount failure'); };
          return origMakeTab.call(this, editor);
        };
        try {
          await app.openNotebook(r);
        } catch (err) {
          primaryErrMsg = String(err && err.message || err);
        }
        const leakedAfterMountFail = tracked.map((x) => `${x.scope}:${x.type}`);
        const destroyedFlag = !!(failedEditor && failedEditor.destroyed);

        // Case 2: editor.destroy() also throws during rollback — original mount error must not be hidden.
        tracked.length = 0;
        app.makeTab = function (editor) {
          const origDestroy = editor.destroy.bind(editor);
          editor.mount = () => { throw new Error('primary mount error'); };
          editor.destroy = () => {
            origDestroy();
            throw new Error('secondary destroy error');
          };
          return origMakeTab.call(this, editor);
        };
        try {
          await app.openNotebook(r);
        } catch (err) {
          guardedErrMsg = String(err && err.message || err);
        }
        return {
          primaryErrMsg,
          destroyedFlag,
          leakedAfterMountFail,
          guardedErrMsg,
          editorsCount: app.editors.length,
          activeNull: app.active === null,
          openingSize: app.opening.size,
        };
      } finally {
        app.makeTab = origMakeTab;
        window.addEventListener = origWinAdd;
        window.removeEventListener = origWinRem;
        document.addEventListener = origDocAdd;
        document.removeEventListener = origDocRem;
      }
    }, rel);
    check(
      'rollback: injected mount failure destroys failed editor, leaves no global listeners, and preserves original error',
      /injected mount failure/.test(mountRollback.primaryErrMsg)
        && mountRollback.destroyedFlag === true
        && mountRollback.leakedAfterMountFail.length === 0
        && /primary mount error/.test(mountRollback.guardedErrMsg)
        && mountRollback.editorsCount === 0
        && mountRollback.activeNull === true
        && mountRollback.openingSize === 0,
      JSON.stringify(mountRollback)
    );

    // ---------- 8e. Desktop-only tools are not offered ----------
    await ed((r) => window.__app.openNotebook(r), rel);
    await page.waitForFunction(() => window.__app.active && window.__app.active.viewer.views.size > 0);
    const offered = [];
    for (const title of ['More', 'Insert picture, table']) {
      await page.locator(`.topbar button[title*="${title}"]`).first().click();
      offered.push(...await page.locator('.menu .menu-item').allTextContents());
      await page.keyboard.press('Escape');
    }
    await page.keyboard.press('Control+e');
    await page.waitForTimeout(200);
    const dead = offered.filter((t) => /Reader:|PDF window|Study session|stickers/i.test(t));
    const stickerButton = await page.locator('.topbar button[title="Stickers"]').count();
    const rawError = await page.locator('.toast', { hasText: 'not supported' }).count();
    check('desktop-only: no PDF window, study session or stickers in the browser',
      offered.length > 5 && dead.length === 0 && stickerButton === 0 && rawError === 0,
      JSON.stringify({ dead, stickerButton, rawError }));
    await ed(() => window.__app.closeEditor(window.__app.active));

    // ---------- 8d. Phone width: every library button can be reached ----------
    await page.setViewportSize({ width: 390, height: 844 });
    await ed(() => window.__app.showLibrary());
    await page.waitForTimeout(300);
    const outside = await ed(() => [...document.querySelectorAll('.lib-actions > *')]
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width < 1 || r.left < 0 || r.right > innerWidth; })
      .map((el) => el.title || el.textContent || el.placeholder));
    check('phone: no library button or field is off the screen', outside.length === 0, JSON.stringify(outside));
    await ed((r) => window.__app.openNotebook(r), rel);
    await page.waitForFunction(() => window.__app.active && window.__app.active.viewer.views.size > 0);
    await page.waitForTimeout(500);
    const overlaps = await ed(() => {
      const boxes = [...window.__app.active.topbar.querySelectorAll('button')]
        .filter((b) => b.offsetParent && b.getBoundingClientRect().width > 0 && !b.classList.contains('split-arrow'))
        .map((b) => ({ t: b.title, r: (b.closest('.split-btn') || b).getBoundingClientRect() }));
      return boxes.flatMap((a, i) => boxes.slice(i + 1)
        .filter((b) => Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1)
        .map((b) => `${a.t} / ${b.t}`));
    });
    check('phone: the toolbar scrolls sideways, no buttons on top of each other', overlaps.length === 0, JSON.stringify(overlaps));
    await page.setViewportSize({ width: 1280, height: 860 });

    // ---------- 9. No console errors (page errors checked by finish(errors)) ----------
    check('errors: zero console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));

    // ---------- 10. Google Drive sync: client id, fake GIS and fake Drive ----------
    await driveSyncSection(browser, tmp);
  } finally {
    if (session) await session.close();
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  finish(errors, { ignore: /^$/ });
})().catch((err) => { console.error(err); process.exit(2); });
