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
});
