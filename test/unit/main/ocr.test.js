'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('node:worker_threads');

const bundledDir = path.join(__dirname, '../../../assets/ocr');
const png = fs.readFileSync(path.join(__dirname, '../../golden/ocr/v17-h-body.png'));

function trackWorkers(t) {
  const workers = [];
  const messages = [];
  const exits = [];
  const onWorker = (worker) => {
    workers.push(worker);
    exits.push(new Promise((resolve) => worker.once('exit', resolve)));
    worker.on('message', (message) => messages.push(message));
  };
  process.on('worker', onWorker);
  t.after(async () => {
    process.off('worker', onWorker);
    await Promise.all(workers.map((worker) => worker.terminate()));
  });
  return { workers, messages, exits };
}

test('1.7: text recognition data comes with the app (complete, no download)', async (t) => {
  const { Ocr, FILES } = require('../../../src/main/ocr');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ocr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ocr = new Ocr({ dir, bundledDir: path.join(__dirname, '..', '..', '..', 'assets', 'ocr') });
  const st = await ocr.status();
  assert.strictEqual(st.installed, true);
  assert.deepStrictEqual(st.langs, FILES.map((f) => f.lang));
  // language data an early 1.7 build downloaded into the app data is removed
  for (const f of FILES) fs.writeFileSync(path.join(dir, f.file), 'old');
  fs.mkdirSync(path.join(dir, 'cache'));
  fs.writeFileSync(path.join(dir, 'cache', 'deu.traineddata'), 'old');
  await ocr.forgetDownloaded();
  assert.deepStrictEqual(fs.readdirSync(dir), []);
  // a damaged install says so instead of failing somewhere later
  const broken = new Ocr({ dir, bundledDir: path.join(dir, 'missing') });
  assert.strictEqual((await broken.status()).installed, false);
  await assert.rejects(() => broken.recognize(Buffer.alloc(1), ['eng']), /reinstall/);
});

for (const [label, langs] of [['requested', ['deu', 'eng', 'rus']], ['default', undefined]]) {
  test(`OCR rejects when a ${label} language is missing`, async (t) => {
    const { ocr, st } = fakePool(1);
    t.after(() => ocr.stop());
    ocr.installed = async () => ['eng', 'rus'];
    await assert.rejects(ocr.recognize(Buffer.alloc(1), langs), /reinstall StudyNotes/);
    assert.deepStrictEqual(st.made, []);
    assert.strictEqual((await ocr.recognize(Buffer.alloc(1), ['eng']))[0].text, 'job 0 by 0');
  });
}

test('OCR rejects a same-size corrupt bundled model', async (t) => {
  const { Ocr, FILES } = require('../../../src/main/ocr');
  const bundledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ocr-corrupt-'));
  t.after(() => fs.rmSync(bundledDir, { recursive: true, force: true }));
  for (const f of FILES) {
    const model = path.join(bundledDir, f.file);
    if (f.lang === 'deu') fs.writeFileSync(model, Buffer.alloc(f.size));
    else fs.copyFileSync(path.join(__dirname, '../../../assets/ocr', f.file), model);
  }
  const ocr = new Ocr({ bundledDir });
  const st = await ocr.status();
  assert.strictEqual(st.installed, false);
  assert.deepStrictEqual(st.langs, ['eng', 'rus']);
  fs.copyFileSync(path.join(__dirname, '../../../assets/ocr/deu.traineddata.gz'), path.join(bundledDir, 'deu.traineddata.gz'));
  await assert.rejects(ocr.recognize(Buffer.alloc(1), ['eng', 'deu']), /reinstall StudyNotes/);
  assert.strictEqual((await new Ocr({ bundledDir }).status()).installed, true);
});

test('OCR drains the queue and ends the real Tesseract threads after a language load fails', { timeout: 15_000 }, async (t) => {
  const { Ocr, FILES } = require('../../../src/main/ocr');
  const { OCR_DATA_ERROR } = require('../../../src/shared/ocr-errors');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ocr-start-'));
  const { workers, messages, exits } = trackWorkers(t);
  const ocr = new Ocr({ bundledDir: dir, maxWorkers: 2 });
  t.after(async () => {
    await ocr.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const { file } of FILES) fs.copyFileSync(path.join(bundledDir, file), path.join(dir, file));
  assert.strictEqual((await ocr.status()).installed, true);
  // The actual Tesseract loadLanguage job rejects after verification. Its
  // createWorker promise stays pending even though the thread is still alive.
  fs.unlinkSync(path.join(dir, 'eng.traineddata.gz'));
  // The other reader is still waiting when the first one reports the error.
  const postMessage = Worker.prototype.postMessage;
  let starts = 0;
  t.mock.method(Worker.prototype, 'postMessage', function (message, ...args) {
    if (message.action === 'load' && ++starts === 2) return;
    return postMessage.call(this, message, ...args);
  });

  const jobs = Array.from({ length: 8 }, () => ocr.recognize(png, ['eng']));
  const results = await Promise.allSettled(jobs);
  assert.ok(messages.some((m) => m.action === 'loadLanguage' && m.status === 'reject'));
  assert.ok(results.every((r) => r.status === 'rejected' && r.reason.message === OCR_DATA_ERROR));
  assert.ok(results.every((r) => r.reason === results[0].reason), 'the queue gets the first startup failure');
  assert.strictEqual(workers.length, 2, 'queued bands do not start replacement workers');
  await assert.rejects(ocr.recognize(png, ['eng']), { message: OCR_DATA_ERROR });
  assert.strictEqual((await ocr.status()).installed, false, 'a failed startup invalidates verification');
  assert.strictEqual(workers.length, 2, 'the retry is rejected during verification');
  await Promise.all(exits);
  assert.ok(workers.every((worker) => worker.threadId === -1), 'the failed batch leaves no live threads');
});

test('OCR aborts a hung startup, reports a retryable timeout and can start again', { timeout: 15_000 }, async (t) => {
  const { Ocr } = require('../../../src/main/ocr');
  const { workers } = trackWorkers(t);
  const ocr = new Ocr({ bundledDir, maxWorkers: 1 });
  t.after(() => ocr.stop());
  assert.strictEqual((await ocr.status()).installed, true);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const postMessage = Worker.prototype.postMessage;
  const hold = t.mock.method(Worker.prototype, 'postMessage', function (message, ...args) {
    if (message.action !== 'load') return postMessage.call(this, message, ...args);
  });
  const result = ocr.recognize(png, ['deu']);
  const rejected = assert.rejects(result, { message: 'Text recognition did not answer – please try again' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(workers.length, 1, 'a real thread is waiting for its startup command');
  t.mock.timers.tick(30_000);
  hold.mock.restore();
  await rejected;

  let liveOnRetry;
  process.once('worker', () => { liveOnRetry = workers[0].threadId; });
  assert.match((await ocr.recognize(png, ['deu']))[0].text, /lässt/);
  assert.strictEqual(liveOnRetry, -1, 'retry waits for the hung thread to exit');
  assert.strictEqual(workers.length, 2);
});

test('OCR readers use the same bundled languages even with an incomplete cache', async (t) => {
  const { Ocr } = require('../../../src/main/ocr');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-ocr-cache-'));
  const serial = new Ocr({ dir: path.join(dir, 'clean'), bundledDir, maxWorkers: 1 });
  const pool = new Ocr({ dir: path.join(dir, 'partial'), bundledDir, maxWorkers: 2 });
  t.after(async () => {
    await Promise.all([serial.stop(), pool.stop()]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // A concurrent cache read can see an empty file while a writer fills it.
  const cache = path.join(pool.dir, 'cache');
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, 'deu.traineddata'), '');
  // The final body line as submitted to OCR in section H of v17.
  const langs = ['deu', 'eng', 'rus'];
  const text = async (ocr) => (await ocr.recognize(png, langs)).map((line) => line.text);
  const expected = await text(serial);
  assert.deepStrictEqual(expected, ['Wo lässt sich an den Diagrammen die Spannung ablesen?']);
  assert.deepStrictEqual(await Promise.all([text(pool), text(pool)]), [expected, expected]);
});

// ---------- several readers at once (a stand-in for Tesseract) ----------
function fakePool(max, { ms = 30 } = {}) {
  const { Ocr } = require('../../../src/main/ocr');
  const st = { made: [], active: 0, most: 0, ended: 0 };
  const ocr = new Ocr({
    dir: os.tmpdir(), bundledDir: path.join(__dirname, '..', '..', '..', 'assets', 'ocr'), maxWorkers: max,
    createWorker: async (langs) => {
      const id = st.made.length;
      st.made.push(langs.join('+'));
      return {
        recognize: async (buf) => {
          st.active++; st.most = Math.max(st.most, st.active);
          await new Promise((r) => setTimeout(r, ms));
          st.active--;
          if (buf[0] === 255) throw new Error('bad picture');
          return { data: { blocks: [{ paragraphs: [{ lines: [{ text: `job ${buf[0]} by ${id}\n`, confidence: 90, bbox: {}, baseline: {}, words: [] }] }] }] } };
        },
        terminate: async () => { st.ended++; },
      };
    },
  });
  // Keep the fake jobs independent of filesystem latency. These tests exercise
  // the scheduler, while the tests above cover the real language files.
  ocr.installed = async () => ['eng', 'deu', 'rus'];
  return { ocr, st };
}
const img = (n) => Buffer.from([n]);

test('ocr pool: one reader for single calls; more only while jobs wait, never above the limit', async () => {
  const { ocr, st } = fakePool(3);
  assert.strictEqual((await ocr.status()).workers, 3);
  await ocr.recognize(img(1), ['eng']);
  await ocr.recognize(img(2), ['eng']);
  assert.strictEqual(st.made.length, 1, 'calls one after the other need one reader');
  const out = await Promise.all([1, 2, 3, 4, 5].map((n) => ocr.recognize(img(n), ['eng'])));
  assert.deepStrictEqual(out.map((l) => l[0].text.split(' ')[1]), ['1', '2', '3', '4', '5'], 'every call gets its own result');
  assert.strictEqual(st.made.length, 3);
  assert.strictEqual(st.most, 3);
  await ocr.stop();
  assert.strictEqual(st.ended, 3);
});

test('ocr pool: a limit of one reads one after the other', async () => {
  const { ocr, st } = fakePool(1);
  await Promise.all([1, 2, 3].map((n) => ocr.recognize(img(n), ['eng'])));
  assert.strictEqual(st.most, 1);
  assert.strictEqual(st.made.length, 1);
  await ocr.stop();
});

test('ocr pool: other languages start new readers after the running jobs; a failed job does not block the next', async () => {
  const { ocr, st } = fakePool(2);
  const a = ocr.recognize(img(1), ['deu', 'eng']), b = ocr.recognize(img(2), ['deu', 'eng']), c = ocr.recognize(img(3), ['rus']);
  const bad = ocr.recognize(img(255), ['rus']);
  const res = await Promise.allSettled([a, b, c, bad]);
  assert.deepStrictEqual(res.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
  assert.match(res[3].reason.message, /bad picture/);
  assert.ok(st.made.slice(0, 2).every((k) => k === 'deu+eng') && st.made.slice(2).every((k) => k === 'rus'), st.made.join(','));
  assert.strictEqual(st.ended, 2, 'the readers with the old languages are ended');
  assert.strictEqual((await ocr.recognize(img(4), ['rus']))[0].text.startsWith('job 4'), true);
  await ocr.stop();
});

test('readers by device: one core stays free, memory sets a limit, eight at most, one always', () => {
  const { readerCount } = require('../../../src/main/ocr');
  const GB = 1e9;
  assert.strictEqual(readerCount(4, 8 * GB), 3); // a laptop with four cores
  assert.strictEqual(readerCount(16, 16 * GB), 8); // many cores: eight at most
  assert.strictEqual(readerCount(12, 1.2 * GB), 3); // little free memory: 40 % of it, 150 MB each
  assert.strictEqual(readerCount(8, 0.2 * GB), 1); // almost none: still one
  assert.strictEqual(readerCount(1, 8 * GB), 1);
  assert.strictEqual(readerCount(2, 8 * GB), 1);
});
