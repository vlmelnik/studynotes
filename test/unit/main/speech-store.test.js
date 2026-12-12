'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { SpeechStore, SILERO_VAD } = require('../../../src/main/speech-store');

const bytes = (n, seed) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const A = bytes(50000, 1);
const B = bytes(70000, 2);
const modelA = { id: 'org/a-gguf', revision: 'r1', filename: 'a-Q8_0.gguf', size: A.length, sha256: sha(A), name: 'A', description: 'Model A', license: 'mit', languages: ['de', 'en'], benchmark: {}, supportsStreaming: false };
const modelB = { id: 'org/b-gguf', revision: 'r2', filename: 'b-Q8_0.gguf', size: B.length, sha256: sha(B), name: 'B', description: 'Model B', license: 'mit', languages: ['en'], benchmark: {}, supportsStreaming: true };

function setup({ serve = {}, slow = false, hang = [], opts = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-speech-store-'));
  const calls = [];
  const fetch = async (url, { headers = {}, signal } = {}) => {
    calls.push({ url, range: headers.Range });
    signal?.throwIfAborted(); // Like fetch, also reject if the deadline passed during local file checks.
    if (hang.some((h) => url.endsWith(h))) {
      return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason || new Error('aborted'))));
    }
    const name = Object.keys(serve).find((k) => url.endsWith(k));
    if (!name) return new Response('missing', { status: 404 });
    const data = serve[name];
    const m = /bytes=(\d+)-/.exec(headers.Range || '');
    const from = m ? Number(m[1]) : 0;
    const body = data.subarray(from);
    const stream = new ReadableStream({
      async start(c) {
        for (let i = 0; i < body.length; i += 8192) {
          if (slow) await new Promise((r) => setTimeout(r, 20));
          if (signal?.aborted) { c.error(signal.reason); return; }
          c.enqueue(body.subarray(i, i + 8192));
        }
        c.close();
      },
    });
    return new Response(stream, { status: m ? 206 : 200, headers: { 'content-length': String(body.length), ...(m ? { 'content-range': `bytes ${from}-${data.length - 1}/${data.length}` } : {}) } });
  };
  const store = new SpeechStore({ dir: path.join(root, 'models'), catalog: { models: [modelA, modelB] }, home: path.join(root, 'home'), appData: path.join(root, 'appdata'), fetch, oldDir: path.join(root, 'old'), ...opts });
  return { root, store, calls };
}

test('download: progress, checksum, then the model is installed and used offline', async () => {
  const { store, calls } = setup({ serve: { 'a-Q8_0.gguf': A, [SILERO_VAD.filename]: Buffer.alloc(0) } });
  const seen = [];
  assert.deepStrictEqual(await store.download(modelA.id, (n, verifying) => seen.push([n, verifying])), { cancelled: false });
  assert.strictEqual(calls.find((c) => c.url.endsWith('a-Q8_0.gguf')).url, 'https://huggingface.co/org/a-gguf/resolve/r1/a-Q8_0.gguf');
  assert.ok(seen.some(([n]) => n === A.length) && seen.at(-1)[1] === true, JSON.stringify(seen.slice(-3)));
  const file = await store.installedPath(modelA.id);
  assert.deepStrictEqual(fs.readFileSync(file), A);
  assert.ok(fs.existsSync(`${file}.verified`) && !fs.existsSync(`${file}.part`));
  const list = await store.list(modelA.id);
  assert.deepStrictEqual(list.map((m) => [m.id, m.state, m.active]), [[modelA.id, 'installed', true], [modelB.id, 'downloadable', false]]);
  const before = calls.length;
  await store.download(modelA.id);
  assert.strictEqual(calls.filter((c) => c.url.endsWith('a-Q8_0.gguf')).length, calls.slice(0, before).filter((c) => c.url.endsWith('a-Q8_0.gguf')).length, 'no second fetch');
});

test('download goes on from the bytes already received', async () => {
  const { store, calls } = setup({ serve: { 'a-Q8_0.gguf': A } });
  fs.mkdirSync(store.dir, { recursive: true });
  fs.writeFileSync(path.join(store.dir, 'a-Q8_0.gguf.part'), A.subarray(0, 20000));
  await store.download(modelA.id);
  assert.strictEqual(calls.find((c) => c.url.endsWith('a-Q8_0.gguf')).range, 'bytes=20000-');
  assert.deepStrictEqual(fs.readFileSync(await store.installedPath(modelA.id)), A);
});

test('a damaged download is refused and thrown away', async () => {
  const bad = Buffer.from(A); bad[100] ^= 1;
  const { store } = setup({ serve: { 'a-Q8_0.gguf': bad } });
  await assert.rejects(store.download(modelA.id), /damaged/);
  assert.strictEqual(await store.installedPath(modelA.id), null);
  assert.ok(!fs.existsSync(path.join(store.dir, 'a-Q8_0.gguf.part')));
});

test('a download can be cancelled; one download at a time', async () => {
  const { store } = setup({ serve: { 'b-Q8_0.gguf': B }, slow: true });
  const p = store.download(modelB.id);
  await assert.rejects(store.download(modelA.id), /Another model/);
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual((await store.list()).find((m) => m.id === modelB.id).state, 'downloading');
  store.cancel(modelB.id);
  assert.deepStrictEqual(await p, { cancelled: true });
  assert.strictEqual(await store.isReady(modelB), false);
});

test('a copy T3 Code or Handy already has is used where it is; removing it keeps their file', async () => {
  const { root, store, calls } = setup();
  const t3 = path.join(root, 'home', '.t3', 'userdata', 'speech', 'models');
  fs.mkdirSync(t3, { recursive: true });
  fs.writeFileSync(path.join(t3, 'a-Q8_0.gguf'), A);
  const handy = path.join(root, 'appdata', 'com.pais.handy', 'models');
  fs.mkdirSync(handy, { recursive: true });
  fs.writeFileSync(path.join(handy, 'b-Q8_0.gguf'), bytes(B.length, 9)); // same size, other bytes
  await store.discover();
  assert.strictEqual(await store.installedPath(modelA.id), path.join(t3, 'a-Q8_0.gguf'));
  assert.strictEqual(await store.isReady(modelB), false, 'a file with other bytes is not used');
  const listed = (await store.list()).find((m) => m.id === modelA.id);
  assert.strictEqual(listed.linkedFrom, path.join(t3, 'a-Q8_0.gguf'));
  assert.strictEqual(calls.length, 0, 'nothing downloaded');
  await store.remove(modelA.id);
  assert.ok(fs.existsSync(path.join(t3, 'a-Q8_0.gguf')), 'their file stays');
  assert.strictEqual(await store.isReady(modelA), false);
});

test('"Use existing": catalog files in a picked folder; a changed file is checked again', async () => {
  const { root, store } = setup();
  const mine = path.join(root, 'mine', 'deep');
  fs.mkdirSync(mine, { recursive: true });
  fs.writeFileSync(path.join(mine, 'renamed.gguf'), B);
  fs.writeFileSync(path.join(mine, 'other.bin'), bytes(123, 3));
  assert.deepStrictEqual(await store.link(`  ${path.join(root, 'mine')}  `), [modelB.id]);
  assert.strictEqual(await store.installedPath(modelB.id), path.join(mine, 'renamed.gguf'));
  // the file is changed in place (same size): no longer trusted
  const changed = Buffer.from(B); changed[5] ^= 1;
  fs.writeFileSync(path.join(mine, 'renamed.gguf'), changed);
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(mine, 'renamed.gguf'), later, later);
  assert.strictEqual(await store.installedPath(modelB.id), null);
});

test('old Whisper files: their size, deleted only when asked', async () => {
  const { root, store } = setup();
  const old = path.join(root, 'old', 'onnx-community', 'whisper-base', 'onnx');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'encoder_model_quantized.onnx'), Buffer.alloc(1000));
  assert.deepStrictEqual(await store.oldModels(), { bytes: 1000 });
  await store.removeOldModels();
  assert.deepStrictEqual(await store.oldModels(), { bytes: 0 });
  assert.ok(fs.existsSync(root));
});

test('the speech filter: a download that hangs is given up after its time, and not tried again for a while', async () => {
  const { store, calls } = setup({ hang: [SILERO_VAD.filename], opts: { vadTimeoutMs: 60, vadRetryMs: 400 } });
  const t0 = Date.now();
  assert.strictEqual(await store.vadPath(), null);
  assert.ok(Date.now() - t0 < 2000);
  const tries = () => calls.filter((c) => c.url.endsWith(SILERO_VAD.filename)).length;
  assert.strictEqual(tries(), 1);
  assert.strictEqual(await store.vadPath(), null);
  assert.strictEqual(tries(), 1, 'no new try during the back-off');
  await new Promise((r) => setTimeout(r, 450));
  await store.vadPath();
  assert.strictEqual(tries(), 2);
});

test('a cancelled download leaves its part, which Settings shows and can delete', async () => {
  const { store } = setup({ serve: { 'b-Q8_0.gguf': B, [SILERO_VAD.filename]: Buffer.alloc(0) }, slow: true });
  // Wait for several chunks instead of assuming the first write takes under 70 ms.
  const p = store.download(modelB.id, (bytes) => {
    if (bytes >= 3 * 8192) store.cancel(modelB.id);
  });
  assert.deepStrictEqual(await p, { cancelled: true });
  const row = (await store.list()).find((m) => m.id === modelB.id);
  assert.ok(row.state === 'downloadable' && row.partial > 0 && row.partial < B.length, JSON.stringify(row));
  await store.remove(modelB.id);
  assert.ok(!(await store.list()).find((m) => m.id === modelB.id).partial);
});
