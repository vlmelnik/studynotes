const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { build } = require('../../../scripts/build');

test('built web entry point uses relative assets and asks crawlers not to index it', async (t) => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-web-build-'));
  t.after(() => fs.rm(tmp, { recursive: true, force: true }));
  const outDir = path.join(tmp, 'dist-web');
  await build({ web: true, outDir });

  const html = await fs.readFile(path.join(outDir, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\s(?:href|src|srcset)\s*=\s*["']?\s*\//i);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.equal(await fs.readFile(path.join(outDir, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n');
  const root = path.join(__dirname, '..', '..', '..');
  assert.equal(
    await fs.readFile(path.join(outDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8'),
    await fs.readFile(path.join(root, 'assets', 'THIRD-PARTY-NOTICES.txt'), 'utf8'),
  );
  assert.equal(
    await fs.readFile(path.join(outDir, 'models', 'NOTICE.txt'), 'utf8'),
    await fs.readFile(path.join(root, 'assets', 'models', 'NOTICE.txt'), 'utf8'),
  );

  // WebView / browser compatibility guard and static update page (>= Chromium 119).
  const checkIdx = html.indexOf('<script src="webview-check.js"></script>');
  const appIdx = html.indexOf('<script type="module" src="app.js"></script>');
  assert.ok(checkIdx >= 0 && appIdx > checkIdx, 'index.html must load webview-check.js before app.js');
  const checkJs = await fs.readFile(path.join(outDir, 'webview-check.js'), 'utf8');
  assert.match(checkJs, /withResolvers/);
  assert.match(checkJs, /transferToFixedLength/);
  assert.match(checkJs, /webview-update\.html/);

  const updateHtml = await fs.readFile(path.join(outDir, 'webview-update.html'), 'utf8');
  assert.doesNotMatch(updateHtml, /\s(?:href|src|srcset)\s*=\s*["']?\s*\//i);
  assert.match(updateHtml, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(updateHtml, /market:\/\/details\?id=com\.google\.android\.webview/);
  assert.match(updateHtml, /Android System WebView/);
  assert.match(updateHtml, /Обновите/);

  const capConfig = JSON.parse(await fs.readFile(path.join(root, 'capacitor.config.json'), 'utf8'));
  assert.equal(capConfig.android.minWebViewVersion, 119);
  assert.equal(capConfig.server.errorPath, 'webview-update.html');
});
