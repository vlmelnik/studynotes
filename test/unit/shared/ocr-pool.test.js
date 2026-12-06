'use strict';
// The OCR pool shared by the desktop (Node worker threads) and the web build
// (browser workers), run with stand-in readers and a hand-driven clock: no
// real timers, no file system, no Tesseract. Every step is awaited explicitly,
// so the results never depend on how busy the machine is.
const test = require('node:test');
const assert = require('node:assert');
const {
  OcrPool, OCR_MODELS, OCR_CLOSED_ERROR, readerCount, linesFromResult, STARTUP_TIMEOUT_MS, JOB_TIMEOUT_MS, IDLE_STOP_MS,
} = require('../../../src/shared/ocr-pool');
const { OCR_DATA_ERROR, OCR_TIMEOUT_ERROR } = require('../../../src/shared/ocr-errors');
const { sha256Hex } = require('../../../src/shared/hash');

// ---------- stand-ins ----------

/** A clock whose timers fire only when the test moves time on. */
function fakeClock() {
  let now = 0, seq = 0;
  const timers = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: now + ms, fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    pending: () => timers.size,
    tick(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = end;
    },
  };
}

/** Lets every pending promise reaction run (no timer involved). */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

function gate() {
  let open, fail;
  const promise = new Promise((a, b) => { open = a; fail = b; });
  return { promise, open, fail };
}

const reading = (text) => ({ data: { blocks: [{ paragraphs: [{ lines: [{ text: text + '\n', confidence: 90, bbox: { x0: 1, y0: 2, x1: 3, y1: 4 }, baseline: {}, words: [{ text, confidence: 91, bbox: {} }] }] }] }] } });

/** Small model files with real digests, so the pool's check runs for real. */
const MODELS = ['eng', 'deu', 'rus'].map((lang) => {
  const bytes = new TextEncoder().encode(`model ${lang}`);
  return { lang, name: lang, file: `${lang}.traineddata.gz`, size: bytes.length, sha256: sha256Hex(bytes), bytes };
});

/**
 * A pool of fake readers. Each recognize() waits for the test to finish it
 * (st.finish(n) / st.fail(n)); `start` decides how a reader comes up.
 */
function fakePool({ max = 3, start, files = MODELS, read } = {}) {
  const clock = fakeClock();
  const st = { made: [], active: 0, most: 0, ended: 0, calls: [], reads: 0 };
  const pool = new OcrPool({
    max, clock, files,
    readModel: async (f) => { st.reads++; return read ? read(f) : files.find((x) => x.file === f.file).bytes; },
    sha256: sha256Hex,
    createWorker: (langs, hooks) => {
      const id = st.made.length;
      st.made.push(langs.join('+'));
      const w = {
        recognize: (image) => {
          st.active++; st.most = Math.max(st.most, st.active);
          const g = gate();
          st.calls.push({ by: id, image, g });
          return g.promise.finally(() => { st.active--; });
        },
        terminate: async () => { st.ended++; },
      };
      return start ? start({ id, langs, hooks, w }) : { ready: Promise.resolve(w) };
    },
  });
  /** Finishes the n-th recognize call with its job number and reader id. */
  st.finish = (n) => { const c = st.calls[n]; c.g.open(reading(`job ${c.image[0]} by ${c.by}`)); };
  st.fail = (n, err) => st.calls[n].g.fail(err);
  return { pool, st, clock };
}
const img = (n) => Uint8Array.of(n);
const textOf = (lines) => lines[0].text;

// ---------- models ----------

test('ocr pool: the models are checked by size and SHA-256, once for concurrent calls', async () => {
  const damaged = MODELS.map((m) => (m.lang === 'deu' ? { ...m, bytes: new TextEncoder().encode('model deX') } : m)); // same size
  const { pool, st } = fakePool({ files: damaged.map((m, i) => ({ ...m, sha256: MODELS[i].sha256 })) });
  const [a, b] = await Promise.all([pool.status(), pool.status()]);
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.installed, false);
  assert.deepStrictEqual(a.langs, ['eng', 'rus']);
  assert.deepStrictEqual(a.files.map((f) => f.lang), ['eng', 'deu', 'rus']);
  assert.strictEqual(st.reads, 3, 'each file is read once');

  const missing = fakePool({ read: (f) => (f.lang === 'rus' ? null : MODELS.find((m) => m.file === f.file).bytes) });
  assert.deepStrictEqual((await missing.pool.status()).langs, ['eng', 'deu']);
  const truncated = fakePool({ read: (f) => MODELS.find((m) => m.file === f.file).bytes.slice(1) });
  assert.deepStrictEqual((await truncated.pool.status()).langs, []);
  const unreadable = fakePool({ read: () => { throw new Error('EACCES'); } });
  assert.strictEqual((await unreadable.pool.status()).installed, false);
});

for (const [label, langs] of [['requested', ['deu', 'eng', 'rus']], ['default', undefined]]) {
  test(`ocr pool: a ${label} language whose model is missing is a data error, without starting a reader`, async () => {
    const { pool, st } = fakePool({ read: (f) => (f.lang === 'deu' ? null : MODELS.find((m) => m.file === f.file).bytes) });
    await assert.rejects(pool.recognize(img(1), langs), { message: OCR_DATA_ERROR });
    assert.deepStrictEqual(st.made, []);
    const ok = pool.recognize(img(2), ['eng']);
    await settle();
    st.finish(0);
    assert.strictEqual(textOf(await ok), 'job 2 by 0');
  });
}

test('the shipped model list: three languages with their sizes and digests', () => {
  assert.deepStrictEqual(OCR_MODELS.map((m) => m.lang), ['eng', 'deu', 'rus']);
  for (const m of OCR_MODELS) {
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
    assert.ok(m.size > 1e6 && m.file === `${m.lang}.traineddata.gz`);
  }
  assert.ok(Object.isFrozen(OCR_MODELS) && OCR_MODELS.every(Object.isFrozen));
});

// ---------- concurrency ----------

test('ocr pool: one reader for single calls; more only while jobs wait, never above the limit', async () => {
  const { pool, st } = fakePool({ max: 3 });
  assert.strictEqual((await pool.status()).workers, 3);
  for (const n of [1, 2]) {
    const one = pool.recognize(img(n), ['eng']);
    await settle();
    st.finish(st.calls.length - 1);
    await one;
  }
  assert.strictEqual(st.made.length, 1, 'calls one after the other need one reader');

  const all = Promise.all([1, 2, 3, 4, 5].map((n) => pool.recognize(img(n), ['eng'])));
  await settle();
  assert.strictEqual(st.made.length, 3, 'two more readers for the waiting jobs');
  assert.strictEqual(st.active, 3);
  assert.strictEqual(st.calls.length, 5, 'three running, two waiting');
  st.finish(2); st.finish(3); st.finish(4);
  await settle();
  st.finish(5); st.finish(6);
  const out = await all;
  assert.deepStrictEqual(out.map((l) => textOf(l).split(' ')[1]), ['1', '2', '3', '4', '5'], 'every call gets its own result');
  assert.strictEqual(st.made.length, 3);
  assert.strictEqual(st.most, 3);
  await pool.stop();
  assert.strictEqual(st.ended, 3);
});

test('ocr pool: a limit of one reads one after the other', async () => {
  const { pool, st } = fakePool({ max: 1 });
  const all = Promise.all([1, 2, 3].map((n) => pool.recognize(img(n), ['eng'])));
  for (let k = 0; k < 3; k++) {
    await settle();
    assert.strictEqual(st.calls.length, k + 1);
    assert.strictEqual(st.active, 1);
    st.finish(k);
  }
  await all;
  assert.strictEqual(st.most, 1);
  assert.strictEqual(st.made.length, 1);
});

test('ocr pool: the limit is between one and eight readers', () => {
  assert.strictEqual(fakePool({ max: 0 }).pool.max, 1);
  assert.strictEqual(fakePool({ max: 50 }).pool.max, 8);
});

test('ocr pool: other languages start new readers after the running jobs; a failed job does not block the next', async () => {
  const { pool, st } = fakePool({ max: 2 });
  const a = pool.recognize(img(1), ['deu', 'eng']), b = pool.recognize(img(2), ['deu', 'eng']);
  const c = pool.recognize(img(3), ['rus']), bad = pool.recognize(img(255), ['rus']);
  await settle();
  assert.deepStrictEqual(st.made, ['deu+eng', 'deu+eng']);
  assert.strictEqual(st.calls.length, 2, 'the Russian jobs wait for the running ones');
  st.finish(0);
  await settle();
  assert.strictEqual(st.calls.length, 2, 'still one German job running');
  st.finish(1);
  await settle();
  assert.deepStrictEqual(st.made, ['deu+eng', 'deu+eng', 'rus', 'rus']);
  assert.strictEqual(st.ended, 2, 'the readers with the old languages are ended');
  st.finish(2);
  st.fail(3, new Error('bad picture'));
  const res = await Promise.allSettled([a, b, c, bad]);
  assert.deepStrictEqual(res.map((r) => r.status), ['fulfilled', 'fulfilled', 'fulfilled', 'rejected']);
  assert.match(res[3].reason.message, /bad picture/);
  const next = pool.recognize(img(4), ['rus']);
  await settle();
  st.finish(4);
  assert.ok(textOf(await next).startsWith('job 4'));
});

// ---------- timeouts and failures ----------

test('ocr pool: a reader that does not answer times out, is ended and replaced', async () => {
  const { pool, st, clock } = fakePool({ max: 1 });
  const hung = pool.recognize(img(1), ['eng']);
  const after = pool.recognize(img(2), ['eng']);
  await settle();
  clock.tick(JOB_TIMEOUT_MS - 1);
  await settle();
  assert.strictEqual(st.ended, 0, 'not before the limit');
  clock.tick(1);
  await assert.rejects(hung, { message: OCR_TIMEOUT_ERROR });
  await settle();
  assert.strictEqual(st.ended, 1, 'the hung reader is ended');
  assert.strictEqual(st.made.length, 2, 'the next job gets a new reader');
  st.finish(1);
  assert.strictEqual(textOf(await after), 'job 2 by 1');
});

test('ocr pool: a startup that does not answer is a retryable timeout; the reader is ended', async () => {
  let kills = 0;
  const hold = gate();
  const { pool, st, clock } = fakePool({
    max: 1,
    start: ({ id, w }) => (id === 0 ? { ready: hold.promise, kill: () => { kills++; return Promise.resolve(); } } : { ready: Promise.resolve(w) }),
  });
  const first = pool.recognize(img(1), ['deu']);
  await settle();
  clock.tick(STARTUP_TIMEOUT_MS);
  await assert.rejects(first, { message: OCR_TIMEOUT_ERROR });
  assert.strictEqual(kills, 1);
  const retry = pool.recognize(img(2), ['deu']);
  await settle();
  assert.strictEqual(st.made.length, 2);
  st.finish(0);
  assert.strictEqual(textOf(await retry), 'job 2 by 1');
  hold.open(null); // (a late answer from the ended reader changes nothing)
  await settle();
  assert.strictEqual(pool.workers.length, 1);
});

test('ocr pool: a startup failure rejects the whole queue with one data error and starts no replacements', async () => {
  const starts = [gate(), gate()];
  let kills = 0;
  const { pool, st } = fakePool({
    max: 2,
    start: ({ id, w }) => (id < 2
      ? { ready: starts[id].promise, kill: () => { kills++; return undefined; } }
      : { ready: Promise.resolve(w) }),
  });
  assert.strictEqual((await pool.status()).installed, true);
  const reads = st.reads;
  const jobs = Array.from({ length: 6 }, (_, n) => pool.recognize(img(n), ['eng']));
  await settle();
  assert.strictEqual(st.made.length, 2);
  starts[0].fail(new Error('language did not load'));
  const res = await Promise.allSettled(jobs);
  assert.ok(res.every((r) => r.status === 'rejected' && r.reason.message === OCR_DATA_ERROR));
  assert.ok(res.every((r) => r.reason === res[0].reason), 'the queue gets the first startup failure');
  assert.match(res[0].reason.cause.message, /did not load/);
  await settle();
  assert.strictEqual(st.made.length, 2, 'queued jobs do not start replacement readers');
  assert.strictEqual(kills, 2, 'the failed and the aborted start are both ended');

  // the second start comes up late: it is not kept
  starts[1].open({ recognize: () => {}, terminate: async () => {} });
  await settle();
  assert.strictEqual(pool.workers.length, 0);
  // the failure invalidates the model check: the next call verifies again
  const next = pool.recognize(img(9), ['eng']);
  await settle();
  assert.ok(st.reads > reads, 'models are checked again after a failed start');
  st.finish(0);
  assert.strictEqual(textOf(await next), 'job 9 by 2');
});

test('ocr pool: failures reported outside the start promise keep their kind (data error vs no answer)', async () => {
  for (const [code, label] of [[OCR_DATA_ERROR, 'a language that does not load'], [OCR_TIMEOUT_ERROR, 'a crashed thread']]) {
    let fail;
    const { pool } = fakePool({ max: 1, start: ({ hooks }) => { fail = hooks.fail; return { ready: new Promise(() => {}) }; } });
    const job = pool.recognize(img(1), ['eng']);
    await settle();
    fail(code, new Error(label));
    await assert.rejects(job, (err) => err.message === code && err.cause.message === label);
  }
});

test('ocr pool: a reader factory that throws is a data error; one that comes up after its start failed is ended', async () => {
  const { pool } = fakePool({ max: 1, start: () => { throw new Error('no workers here'); } });
  await assert.rejects(pool.recognize(img(1), ['eng']), (err) => err.message === OCR_DATA_ERROR && /no workers/.test(err.cause.message));

  // without kill(): a reader that answers after the timeout is ended when it comes up
  const late = gate();
  let ended = 0;
  const b = fakePool({ max: 1, start: () => ({ ready: late.promise }) });
  const job = b.pool.recognize(img(1), ['eng']);
  await settle();
  b.clock.tick(STARTUP_TIMEOUT_MS);
  await assert.rejects(job, { message: OCR_TIMEOUT_ERROR });
  late.open({ recognize: () => {}, terminate: async () => { ended++; } });
  await settle();
  assert.strictEqual(ended, 1);
});

test('ocr pool: idle readers are ended after two minutes; waiting jobs are kept by stop()', async () => {
  const { pool, st, clock } = fakePool({ max: 1 });
  const one = pool.recognize(img(1), ['eng']);
  await settle();
  st.finish(0);
  await one;
  clock.tick(IDLE_STOP_MS - 1);
  await settle();
  assert.strictEqual(st.ended, 0);
  clock.tick(1);
  await settle();
  assert.strictEqual(st.ended, 1);
  assert.strictEqual(pool.workers.length, 0);
  const two = pool.recognize(img(2), ['eng']);
  await settle();
  st.finish(1);
  assert.strictEqual(textOf(await two), 'job 2 by 1');
});

// ---------- a model check that did not finish ----------

test('ocr pool: a model read that fails is retried by the next call, not remembered as missing', async () => {
  let down = true;
  const { pool, st } = fakePool({ max: 1, read: (f) => {
    if (down && f.lang === 'deu') throw new Error('network down');
    return MODELS.find((m) => m.file === f.file).bytes;
  } });
  const [a, b] = await Promise.all([pool.status(), pool.status()]);
  assert.strictEqual(st.reads, 3, 'concurrent calls share the check in flight');
  assert.deepStrictEqual([a.installed, a.langs], [false, ['eng', 'rus']]);
  assert.deepStrictEqual(b, a);
  // a job that needs the unchecked language asks for a retry instead of a reinstall
  await assert.rejects(pool.recognize(img(1), ['deu']), { message: OCR_TIMEOUT_ERROR });
  assert.deepStrictEqual(st.made, []);
  assert.ok(st.reads > 3, 'every call checks again while the read fails');
  down = false;
  assert.strictEqual((await pool.status()).installed, true, 'the next call checks again');
  const reads = st.reads;
  await pool.status();
  assert.strictEqual(st.reads, reads, 'a complete check is kept');
  const job = pool.recognize(img(2), ['deu']);
  await settle();
  st.finish(0);
  assert.strictEqual(textOf(await job), 'job 2 by 0');
});

test('ocr pool: a failing digest is retried too; a wrong digest is remembered', async () => {
  let calls = 0;
  const clock = fakeClock();
  const pool = new OcrPool({
    clock, files: MODELS, createWorker: () => Promise.reject(new Error('unused')),
    readModel: async (f) => MODELS.find((m) => m.file === f.file).bytes,
    sha256: (bytes) => { if (++calls <= 3) throw new Error('digest unavailable'); return sha256Hex(bytes); },
  });
  assert.deepStrictEqual((await pool.status()).langs, []);
  assert.strictEqual((await pool.status()).installed, true);
  assert.strictEqual(calls, 6);
});

// ---------- closing for good ----------

test('ocr pool: close() during a startup rejects the job, ends the reader and never starts another', async () => {
  const hold = gate();
  let kills = 0;
  const { pool, st } = fakePool({ max: 2, start: () => ({ ready: hold.promise, kill: () => { kills++; return undefined; } }) });
  const jobs = [pool.recognize(img(1), ['eng']), pool.recognize(img(2), ['eng'])];
  await settle();
  assert.strictEqual(st.made.length, 2);
  await pool.close();
  const res = await Promise.allSettled(jobs);
  assert.ok(res.every((r) => r.status === 'rejected' && r.reason.message === OCR_CLOSED_ERROR), JSON.stringify(res.map((r) => r.reason?.message)));
  await settle();
  assert.strictEqual(kills, 2, 'both starting readers are ended');
  hold.open({ recognize: () => {}, terminate: async () => { st.ended++; } });
  await settle();
  assert.strictEqual(pool.workers.length, 0, 'a reader that comes up after close() is not kept');
  await assert.rejects(pool.recognize(img(3), ['eng']), { message: OCR_CLOSED_ERROR });
  await settle();
  assert.strictEqual(st.made.length, 2, 'nothing starts after close()');
});

test('ocr pool: close() rejects running and queued jobs, ends the readers and leaves no timers', async () => {
  const { pool, st, clock } = fakePool({ max: 1 });
  const running = pool.recognize(img(1), ['eng']);
  const queued = pool.recognize(img(2), ['eng']);
  const checking = pool.recognize(img(3), ['deu']);
  await settle();
  assert.strictEqual(st.calls.length, 1);
  await pool.close();
  for (const job of [running, queued, checking]) await assert.rejects(job, { message: OCR_CLOSED_ERROR });
  assert.strictEqual(st.ended, 1);
  assert.strictEqual(clock.pending(), 0, 'no job, startup or idle timer is left');
  st.finish(0); // (a late answer changes nothing)
  await settle();
  assert.strictEqual(st.made.length, 1);
  await pool.close(); // (twice is fine)
});

// ---------- the parts every engine shares ----------

test('Tesseract blocks become lines the same way on every engine', () => {
  const r = { data: { blocks: [{ paragraphs: [
    { lines: [{ text: 'Wo lässt sich  \n', confidence: 93, bbox: { x0: 1, y0: 2, x1: 30, y1: 12 }, baseline: { x0: 1, y0: 11, x1: 30, y1: 11 },
      words: [{ text: 'Wo', confidence: 95, bbox: { x0: 1, y0: 2, x1: 8, y1: 12 }, symbols: [] }] }] },
    { lines: [{ text: '   \n', confidence: 0, bbox: {}, words: [] }, { text: 'end', confidence: 80, bbox: {}, baseline: {} }] },
  ] }] } };
  assert.deepStrictEqual(linesFromResult(r), [
    { text: 'Wo lässt sich', conf: 93, bbox: { x0: 1, y0: 2, x1: 30, y1: 12 }, baseline: { x0: 1, y0: 11, x1: 30, y1: 11 }, words: [{ text: 'Wo', conf: 95, bbox: { x0: 1, y0: 2, x1: 8, y1: 12 } }] },
    { text: 'end', conf: 80, bbox: {}, baseline: {}, words: [] },
  ]);
  assert.deepStrictEqual(linesFromResult({ data: {} }), []);
});

test('recorded de/en/ru desktop readings come back unchanged through the shared block-to-line conversion', () => {
  // Every engine hands the pool Tesseract's block tree; the lines (and so the
  // recorded layout in test/golden/ocr/raw/expect.json) depend only on that tree.
  const fs = require('fs');
  const path = require('path');
  const dir = path.join(__dirname, '..', '..', 'golden', 'ocr', 'raw');
  const files = fs.readdirSync(dir).filter((f) => /^(de|en|ru)-.*\.json$/.test(f));
  assert.deepStrictEqual([...new Set(files.map((f) => f.slice(0, 2)))].sort(), ['de', 'en', 'ru']);
  for (const f of files) {
    const { first } = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const tree = { data: { blocks: first.map((l) => ({ paragraphs: [{ lines: [{
      text: l.text + '\n', confidence: l.conf, bbox: l.bbox, baseline: l.baseline,
      words: l.words.map((w) => ({ text: w.text, confidence: w.conf, bbox: w.bbox, symbols: [] })),
    }] }] })) } };
    const want = first.map(({ blk, ...l }) => l); // (blk: the band a line came from, added later by the editor)
    assert.deepStrictEqual(linesFromResult(tree), want, f);
  }
});

test('readers by device: one core stays free, memory sets a limit, eight at most, one always', () => {
  const GB = 1e9;
  assert.strictEqual(readerCount(4, 8 * GB), 3); // a laptop with four cores
  assert.strictEqual(readerCount(16, 16 * GB), 8); // many cores: eight at most
  assert.strictEqual(readerCount(12, 1.2 * GB), 3); // little free memory: 40 % of it, 150 MB each
  assert.strictEqual(readerCount(8, 0.2 * GB), 1); // almost none: still one
  assert.strictEqual(readerCount(1, 8 * GB), 1);
  assert.strictEqual(readerCount(2, 8 * GB), 1);
});
