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

// ---------- the desktop pool (scheduling itself: test/unit/shared/ocr-pool.test.js) ----------
test('desktop OCR is the shared pool with a reader limit of one to eight', async (t) => {
  const { Ocr } = require('../../../src/main/ocr');
  const { OcrPool } = require('../../../src/shared/ocr-pool');
  const made = [];
  const ocr = new Ocr({ bundledDir, maxWorkers: 20, createWorker: (langs) => {
    made.push(langs.join('+'));
    return Promise.resolve({
      recognize: async (image) => ({ data: { blocks: [{ paragraphs: [{ lines: [{ text: 'bytes ' + image.length, words: [] }] }] }] } }),
      terminate: async () => {},
    });
  } });
  t.after(() => ocr.stop());
  assert.ok(ocr instanceof OcrPool);
  assert.strictEqual((await ocr.status()).workers, 8);
  assert.strictEqual(new Ocr({ bundledDir, maxWorkers: 1 }).max, 1);
  assert.strictEqual((await ocr.recognize(new Uint8Array(3), ['deu']))[0].text, 'bytes 3');
  assert.deepStrictEqual(made, ['deu']);
});
