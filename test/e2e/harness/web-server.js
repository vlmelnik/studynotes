// Serves a web build (dist-web/) like the Pages site and starts a headless
// Chromium that ends with the test runner. Used by web-smoke.js and by the web
// host of the shared harness (harness/web.js).
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { fork } = require('child_process');
const { once } = require('events');
const { chromium } = require('playwright-core');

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
  const driver = fork(__filename, [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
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

if (require.main === module) {
  // The IPC channel closes even when the runner is hard-killed. Exiting
  // here runs Playwright's process-tree cleanup for any launched Chromium.
  process.on('disconnect', () => process.exit(0));
  serveChromium().then((server) => process.send(server.wsEndpoint()));
}

module.exports = { WEB_PATH, changedFiles, startStaticServer, launchChromium };
