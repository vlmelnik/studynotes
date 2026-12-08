'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const path = require('path');
const { SpeechClient, attachSpeechPort } = require('../../../src/main/speech-proc');

// In-process stand-in for Electron's utilityProcess.fork: structuredClone
// models the binary MessagePort serialization between main and child.
function makeHarness(createSpeech) {
  const spawned = [];
  const fork = (mod, args, opts) => {
    const parent = new EventEmitter();
    const child = new EventEmitter();
    let alive = true;
    parent.postMessage = (msg) => {
      if (!alive) return;
      const cloned = structuredClone(msg);
      queueMicrotask(() => { if (alive) child.emit('message', { data: cloned }); });
    };
    child.postMessage = (msg) => {
      if (!alive) return;
      const cloned = structuredClone(msg);
      queueMicrotask(() => { if (alive) parent.emit('message', cloned); });
    };
    parent.crash = (code = 1) => {
      if (!alive) return;
      alive = false;
      parent.emit('exit', code);
    };
    parent.killed = false;
    parent.kill = () => {
      parent.killed = true;
      if (!alive) return false;
      alive = false;
      queueMicrotask(() => parent.emit('exit', 0));
      return true;
    };
    const speech = createSpeech(args[0], spawned.length);
    attachSpeechPort(child, speech);
    const entry = { mod, args, opts, parent, child, speech };
    spawned.push(entry);
    return parent;
  };
  return { fork, spawned };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('speech-proc: lazy start, keeps child alive across requests, forwards status/download/remove/transcribe and progress', async () => {
  const receivedSamples = [];
  const { fork, spawned } = makeHarness((dir) => ({
    dir,
    downloaded: false,
    async status(key) {
      if (key === 'bad') throw new Error('Unknown model');
      return { downloaded: this.downloaded, size: this.downloaded ? 42 : 0 };
    },
    async download(key, progress) {
      progress(0.25, 'encoder.onnx');
      progress(1, 'decoder.onnx');
      this.downloaded = true;
      return { downloaded: true, size: 42 };
    },
    async remove() {
      this.downloaded = false;
    },
    async transcribe(samples, opts, progress) {
      receivedSamples.push(samples);
      progress(0.5, 'model.onnx');
      if (!(samples instanceof Float32Array) || !samples.length) throw new Error('No audio.');
      return opts && opts.detail ? { text: `len=${samples.length}`, language: opts.language || 'german' } : `len=${samples.length}`;
    },
  }));

  const modelDir = path.join('tmp', 'models', 'speech');
  const client = new SpeechClient(modelDir, { fork });
  assert.strictEqual(spawned.length, 0, 'not started before first request');

  assert.deepStrictEqual(await client.status('base'), { downloaded: false, size: 0 });
  assert.strictEqual(spawned.length, 1);
  assert.strictEqual(spawned[0].args[0], modelDir);
  assert.strictEqual(spawned[0].opts.serviceName, 'StudyNotes speech');
  assert.ok(spawned[0].mod.endsWith(path.join('src', 'main', 'speech-proc.js')));

  const dlProgress = [];
  assert.deepStrictEqual(await client.download('base', (f, file) => dlProgress.push([f, file])), { downloaded: true, size: 42 });
  assert.deepStrictEqual(dlProgress, [[0.25, 'encoder.onnx'], [1, 'decoder.onnx']]);

  // Subarray view is trimmed to only its own bytes before crossing the port
  const big = new Float32Array(1000);
  big.set([0.25, -0.5, 0.75, 1.0], 100);
  const view = big.subarray(100, 104);
  const trProgress = [];
  const res = await client.transcribe(view, { language: 'russian', detail: true }, (f, file) => trProgress.push([f, file]));
  assert.deepStrictEqual(res, { text: 'len=4', language: 'russian' });
  assert.deepStrictEqual(trProgress, [[0.5, 'model.onnx']]);
  assert.ok(receivedSamples[0] instanceof Float32Array);
  assert.strictEqual(receivedSamples[0].buffer.byteLength, 16, 'subarray backing buffer is trimmed');
  assert.deepStrictEqual([...receivedSamples[0]], [0.25, -0.5, 0.75, 1.0]);

  await assert.rejects(() => client.status('bad'), /Unknown model/);
  await assert.rejects(() => client.transcribe([1, 2, 3]), /No audio/);

  await client.remove('base');
  assert.deepStrictEqual(await client.status('base'), { downloaded: false, size: 0 });
  assert.strictEqual(spawned.length, 1, 'same child stays alive across calls');

  client.stop();
  assert.strictEqual(spawned[0].parent.killed, true);
});

test('speech-proc: crash rejects in-flight requests cleanly and restarts on the next request', async () => {
  const gates = [];
  const { fork, spawned } = makeHarness((_dir, generation) => ({
    async transcribe(samples) {
      if (generation === 0) {
        const d = deferred();
        gates.push(d);
        return d.promise;
      }
      return `recovered gen=${generation} n=${samples.length}`;
    },
    async status() { return { downloaded: true, size: generation }; },
  }));

  const client = new SpeechClient('dir', { fork });
  const p1 = client.transcribe(new Float32Array(1600), { model: 'base' });
  const p2 = client.transcribe(new Float32Array(3200), { model: 'base' });
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(spawned.length, 1);

  spawned[0].parent.crash(1);
  await assert.rejects(() => p1, /Speech recognition stopped unexpectedly/);
  await assert.rejects(() => p2, /Speech recognition stopped unexpectedly/);
  assert.strictEqual(client.wait.size, 0);

  // Next request automatically starts a new child and succeeds
  assert.strictEqual(await client.transcribe(new Float32Array(800), { model: 'base' }), 'recovered gen=1 n=800');
  assert.deepStrictEqual(await client.status('base'), { downloaded: true, size: 1 });
  assert.strictEqual(spawned.length, 2);

  client.stop();
});

test('speech-proc: concurrent requests both complete with their own results and progress', async () => {
  const pending = new Map();
  const { fork, spawned } = makeHarness(() => ({
    async transcribe(samples, opts, progress) {
      const label = opts.label;
      progress(0.1, `${label}-start`);
      const d = deferred();
      pending.set(label, { d, progress, n: samples.length });
      const text = await d.promise;
      progress(1, `${label}-done`);
      return { text, language: opts.language };
    },
    async status(key) {
      return { downloaded: true, size: key.length };
    },
  }));

  const client = new SpeechClient('dir', { fork });
  const chatProg = [];
  const dictProg = [];
  const chatReq = client.transcribe(new Float32Array(4000), { label: 'chat', language: 'english' }, (f, file) => chatProg.push([f, file]));
  const dictReq = client.transcribe(new Float32Array(1000), { label: 'dict', language: 'german' }, (f, file) => dictProg.push([f, file]));
  const statusReq = client.status('base');

  await new Promise((r) => setImmediate(r));
  assert.strictEqual(spawned.length, 1, 'concurrent calls share one child');
  assert.deepStrictEqual(await statusReq, { downloaded: true, size: 4 });
  assert.ok(pending.has('chat') && pending.has('dict'), 'both transcriptions in flight at once');

  // Dictation phrase finishes while the longer chat audio is still running
  pending.get('dict').d.resolve('dictated phrase');
  assert.deepStrictEqual(await dictReq, { text: 'dictated phrase', language: 'german' });

  pending.get('chat').d.resolve('chat attachment');
  assert.deepStrictEqual(await chatReq, { text: 'chat attachment', language: 'english' });

  assert.deepStrictEqual(chatProg, [[0.1, 'chat-start'], [1, 'chat-done']]);
  assert.deepStrictEqual(dictProg, [[0.1, 'dict-start'], [1, 'dict-done']]);

  client.stop();
});

test('speech-proc: stop rejects in-flight calls and an older child exit does not affect a restarted child', async () => {
  const gates = [];
  const { fork, spawned } = makeHarness((_dir, generation) => ({
    async transcribe() {
      const d = deferred();
      gates.push({ generation, d });
      return d.promise;
    },
  }));

  const client = new SpeechClient('dir', { fork });
  const first = client.transcribe(new Float32Array(160));
  await new Promise((r) => setImmediate(r));

  client.stop();
  await assert.rejects(() => first, /Speech recognition stopped/);

  // Start a new request before the old child's async exit fires
  const second = client.transcribe(new Float32Array(160));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(spawned.length, 2);

  gates[1].d.resolve('second ok');
  assert.strictEqual(await second, 'second ok');

  client.stop();
});

test('speech-proc: works end-to-end with Speech and a fake pipeline', async () => {
  delete process.env.STUDYNOTES_SPEECH_FAKE;
  const { Speech } = require('../../../src/main/speech');
  const { fork } = makeHarness((dir) => {
    const s = new Speech(dir);
    const asr = async (samples, opts) => ({ text: ` heard ${samples.length} in ${opts.language} ` });
    asr.model = {};
    s.pipes.set('base', Promise.resolve(asr));
    return s;
  });
  const client = new SpeechClient('unused', { fork });
  try {
    const got = await client.transcribe(new Float32Array(16000), { model: 'base', language: 'russian', detail: true });
    assert.deepStrictEqual(got, { text: 'heard 16000 in russian', language: 'russian' });
    await assert.rejects(() => client.transcribe(new Float32Array(0)), /No audio/);
  } finally {
    client.stop();
  }
});

test('speech-proc: ends an idle child (frees the model) and says why a child died', async () => {
  const { fork, spawned } = makeHarness(() => ({ async status() { return { downloaded: false }; } }));
  const client = new SpeechClient('dir', { fork, idleMs: 20 });
  await client.status('base');
  await new Promise((r) => setTimeout(r, 5));
  await client.status('base'); // a request in time keeps it
  assert.strictEqual(spawned.length, 1);
  assert.ok(!spawned[0].parent.killed);
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(spawned[0].parent.killed, 'idle child killed');
  await client.status('base');
  assert.strictEqual(spawned.length, 2, 'the next request starts a new one');

  const hang = deferred();
  spawned[1].speech.status = () => hang.promise;
  const p = client.status('base');
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(!spawned[1].parent.killed, 'not killed while a request runs');
  spawned[1].parent.crash(3221225477);
  await assert.rejects(p, /stopped unexpectedly \(exit code 3221225477\)/);
  client.stop();
});

// a recogniser whose transcriptions finish when the test says so
function slowSpeech(runs) {
  return () => ({
    transcribe(samples, opts) {
      const run = { opts, ...deferred() };
      runs.push(run);
      return run.promise;
    },
  });
}
const settle = () => new Promise((r) => setImmediate(r));

test('speech-proc: a final transcription tells the running live pass to stop and does not wait for it', async () => {
  const runs = [];
  const { fork } = makeHarness(slowSpeech(runs));
  const client = new SpeechClient('dir', { fork, idleMs: 0 });
  const live = client.transcribe(new Float32Array(8), { live: true, detail: true });
  await settle();
  assert.strictEqual(runs[0].opts.aborted(), false);
  const final = client.transcribe(new Float32Array(16), { detail: true });
  await settle();
  assert.strictEqual(runs.length, 2, 'the final pass is running at once');
  assert.strictEqual(runs[0].opts.aborted(), true);
  assert.strictEqual(runs[1].opts.aborted, undefined);
  runs[0].reject(new Error('aborted'));
  assert.deepStrictEqual(await live, { text: '', stale: true });
  runs[1].resolve({ text: 'final', language: 'german' });
  assert.deepStrictEqual(await final, { text: 'final', language: 'german' });
  client.stop();
});

test('speech-proc: a live pass is dropped while another transcription runs; a real error still arrives', async () => {
  const runs = [];
  const { fork } = makeHarness(slowSpeech(runs));
  const client = new SpeechClient('dir', { fork, idleMs: 0 });
  const final = client.transcribe(new Float32Array(16), { detail: true });
  await settle();
  assert.deepStrictEqual(await client.transcribe(new Float32Array(8), { live: true, detail: true }), { text: '', stale: true });
  assert.strictEqual(runs.length, 1);
  runs[0].resolve({ text: 'final' });
  await final;
  const broken = client.transcribe(new Float32Array(8), { live: true, detail: true });
  await settle();
  runs[1].reject(new Error('Unknown model'));
  await assert.rejects(broken, /Unknown model/);
  client.stop();
});
