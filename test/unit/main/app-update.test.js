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

test('update: the Windows installer of a release', () => {
  const r = release('v1.9.0', ['StudyNotes-1.9.0-win-x64.zip', 'StudyNotes-Setup-1.9.0.exe']);
  assert.deepStrictEqual(pickInstaller(r), { version: '1.9.0', name: 'StudyNotes-Setup-1.9.0.exe', url: 'https://example.test/StudyNotes-Setup-1.9.0.exe', size: 100, page: r.html_url });
  assert.strictEqual(pickInstaller(release('ocr-data-1', ['eng.traineddata'])), null);
});

test('update: asks GitHub for the latest release, says only when it is newer', async () => {
  const fetch = async (url) => { assert.match(url, /api\.github\.com\/repos\/vlmelnik\/studynotes\/releases\/latest/); return { ok: true, json: async () => release('v1.9.0', ['StudyNotes-Setup-1.9.0.exe']) }; };
  assert.strictEqual((await checkUpdate({ current: '1.9.0-beta.4', fetch })).version, '1.9.0');
  assert.strictEqual(await checkUpdate({ current: '1.9.0', fetch }), null);
  await assert.rejects(checkUpdate({ current: '1.0.0', fetch: async () => ({ ok: false, status: 403 }) }), /403/);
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
