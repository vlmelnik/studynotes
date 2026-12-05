'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { newer, pickInstaller, checkUpdate } = require('../../../src/main/app-update');

test('update: which version is newer (a release beats its own betas)', () => {
  assert.strictEqual(newer('1.9.0', '1.8.0'), true);
  assert.strictEqual(newer('v1.10.0', '1.9.3'), true);
  assert.strictEqual(newer('1.9.0', '1.9.0-beta.4'), true);
  assert.strictEqual(newer('1.9.0-beta.5', '1.9.0-beta.4'), true);
  assert.strictEqual(newer('1.8.0', '1.9.0-beta.4'), false);
  assert.strictEqual(newer('1.9.0', '1.9.0'), false);
  assert.strictEqual(newer('1.9.0-beta.4', '1.9.0'), false);
  assert.strictEqual(newer('nonsense', '1.0.0'), false);
});

const release = (tag, names) => ({ tag_name: tag, html_url: `https://github.com/x/y/releases/tag/${tag}`, assets: names.map((name) => ({ name, size: 100, browser_download_url: `https://example.test/${name}` })) });
const appRelease = (version, flags) => ({ ...release(`v${version}`, [`StudyNotes-Setup-${version}.exe`]), ...flags });

test('update: the Windows installer of a release', () => {
  const r = release('v1.9.0', ['StudyNotes-1.9.0-win-x64.zip', 'StudyNotes-Setup-1.9.0.exe']);
  assert.deepStrictEqual(pickInstaller(r), { version: '1.9.0', name: 'StudyNotes-Setup-1.9.0.exe', url: 'https://example.test/StudyNotes-Setup-1.9.0.exe', size: 100, page: r.html_url });
  assert.strictEqual(pickInstaller(release('ocr-data-1', ['eng.traineddata'])), null);
});

test('update: asks GitHub for the latest release, says only when it is newer', async () => {
  const fetch = async (url) => { assert.match(url, /api\.github\.com\/repos\/vlmelnik\/studynotes\/releases\/latest/); return { ok: true, json: async () => release('v1.9.0', ['StudyNotes-Setup-1.9.0.exe']) }; };
  assert.strictEqual((await checkUpdate({ current: '1.8.0', fetch })).version, '1.9.0');
  assert.strictEqual(await checkUpdate({ current: '1.9.0', fetch }), null);
  for (const rel of [appRelease('2.0.0-rc.1'), appRelease('2.0.0', { prerelease: true }), appRelease('2.0.0', { draft: true })]) {
    assert.strictEqual(await checkUpdate({ current: '1.9.0', fetch: async () => ({ ok: true, json: async () => rel }) }), null);
  }
  await assert.rejects(checkUpdate({ current: '1.0.0', fetch: async () => ({ ok: false, status: 403 }) }), /403/);
});

test('update: beta and RC builds pick the highest eligible installer in the release list', async () => {
  const releases = [
    appRelease('1.9.0-beta.9'), appRelease('2.0.0', { draft: true }),
    release('v2.0.0-rc.1', ['data.zip']), appRelease('1.8.2'), appRelease('1.9.0-beta.10'),
  ];
  const fetch = async (url) => {
    assert.match(url, /\/releases\?per_page=10$/);
    return { ok: true, json: async () => releases };
  };
  assert.strictEqual((await checkUpdate({ current: '1.9.0-beta.8', fetch })).version, '1.9.0-beta.10');
  assert.strictEqual(await checkUpdate({ current: '1.9.0-rc', fetch }), null);
  releases.unshift(appRelease('1.9.0'));
  assert.strictEqual((await checkUpdate({ current: '1.9.0-rc', fetch })).version, '1.9.0');
});

test('update: optional Worker receives version, channel and OS and can answer with no update', async () => {
  const fetch = async (url, options) => {
    assert.strictEqual(String(url), 'https://updates.example.test/v1/update?v=1.9.0-rc&ch=beta&os=win');
    assert.strictEqual(options.credentials, 'omit');
    return { ok: true, json: async () => null };
  };
  assert.strictEqual(await checkUpdate({ current: '1.9.0-rc', fetch, workerUrl: 'https://updates.example.test', platform: 'win32' }), null);
});

test('update: accepts a Worker installer from the release repository', async () => {
  const inst = pickInstaller(appRelease('1.9.0'));
  inst.url = 'https://github.com/vlmelnik/studynotes/releases/download/v1.9.0/' + inst.name;
  inst.page = 'https://github.com/vlmelnik/studynotes/releases/tag/v1.9.0';
  const fetch = async () => ({ ok: true, json: async () => inst });
  assert.deepStrictEqual(await checkUpdate({ current: '1.8.0', fetch, workerUrl: 'https://updates.example.test', platform: 'win32' }), inst);
});

test('update: falls back to GitHub when the Worker is down or returns an invalid installer', async () => {
  for (const worker of [
    () => { throw new Error('offline'); },
    () => ({ ok: false, status: 503 }),
    () => ({ ok: true, json: async () => { throw new SyntaxError('bad JSON'); } }),
    () => ({ ok: true, json: async () => pickInstaller(appRelease('2.0.0')) }),
  ]) {
    const fetch = async (url) => {
      if (String(url).startsWith('https://updates.example.test/')) return worker();
      assert.match(url, /\/releases\/latest$/);
      return { ok: true, json: async () => appRelease('1.9.0') };
    };
    assert.strictEqual((await checkUpdate({ current: '1.8.0', fetch, workerUrl: 'https://updates.example.test', platform: 'win32' })).version, '1.9.0');
  }
});

test('update: the installer is downloaded whole, a cut-off download is not kept', async () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { download } = require('../../../src/main/app-update');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-upd-'));
  const body = (chunks) => ({ getReader() { let i = 0; return { read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }) }; } });
  const fetch = (chunks) => async () => ({ ok: true, body: body(chunks), headers: { get: () => '6' } });
  const inst = { name: 'StudyNotes-Setup-9.0.0.exe', url: 'x', size: 6 };
  const seen = [];
  const file = await download(inst, { fetch: fetch([Buffer.from('abc'), Buffer.from('def')]), dir, onProgress: (p) => seen.push(p) });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'abcdef');
  assert.deepStrictEqual(seen, [0.5, 1]);
  fs.rmSync(file);
  await assert.rejects(download(inst, { fetch: fetch([Buffer.from('abc')]), dir }), /incomplete/);
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
