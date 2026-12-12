'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const path = require('path');
const { SpeechClient } = require('../../../src/main/speech-proc');
const { SpeechWorker, attachSpeechPort } = require('../../../src/main/speech-engine');
const fake = require('../../../src/main/speech-fake');

// In-process stand-in for Electron's utilityProcess.fork: structuredClone
// models the binary MessagePort serialization between main and child.
function makeHarness(createWorker = () => new SpeechWorker(fake)) {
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
    const worker = createWorker(spawned.length, opts);
    attachSpeechPort(child, async () => worker);
    spawned.push({ mod, args, opts, parent, worker });
    return parent;
  };
  return { fork, spawned };
}

const MODEL = 'C:/models/parakeet-ultra-Q8_0.gguf';
const STREAMING = 'C:/models/parakeet-unified-en-0.6b-Q8_0.gguf';
const VAD = 'C:/models/silero-vad-v6.2-F32.gguf';
const req = (o = {}) => ({ modelPath: MODEL, vadPath: VAD, device: 'auto', language: 'auto', filterSilence: true, removeFillers: true, streaming: true, ...o });
const tone = (sec, amp = 0.2) => Float32Array.from({ length: Math.round(sec * 16000) }, (_, i) => amp * Math.sin(i / 5));
const settle = () => new Promise((r) => setImmediate(r));

test('speech-proc: starts lazily in its own process, one child for many requests', async () => {
  const { fork, spawned } = makeHarness();
  const client = new SpeechClient({ fork, env: { PATH: 'x', ELECTRON_RUN_AS_NODE: '1' } });
  assert.strictEqual(spawned.length, 0);
  assert.match(await client.transcribe(tone(2), req()), /^fake transcript 2\.\d s CPU\.$/);
  assert.strictEqual(spawned.length, 1);
  assert.ok(spawned[0].mod.endsWith(path.join('src', 'main', 'speech-engine.js')));
  assert.strictEqual(spawned[0].opts.serviceName, 'StudyNotes speech');
  assert.strictEqual(spawned[0].opts.env.PATH, 'x');
  assert.ok(!('ELECTRON_RUN_AS_NODE' in spawned[0].opts.env));
  assert.ok(!('TRANSCRIBE_BACKENDS' in spawned[0].opts.env));
  await client.transcribe(tone(1), req());
  assert.strictEqual(spawned.length, 1);
  client.stop();
  assert.ok(spawned[0].parent.killed);
});

test('speech-proc: a subarray view crosses with only its own bytes', async () => {
  const got = [];
  const { fork } = makeHarness(() => ({ transcribe: async (pcm) => { got.push(pcm); return 'ok'; } }));
  const client = new SpeechClient({ fork });
  const big = new Float32Array(1000);
  big.set([0.25, -0.5, 0.75, 1], 100);
  await client.transcribe(big.subarray(100, 104), req());
  assert.strictEqual(got[0].buffer.byteLength, 16);
  assert.deepStrictEqual([...got[0]], [0.25, -0.5, 0.75, 1]);
  client.stop();
});

test('speech-proc: CPU runs in a process without graphics drivers; changing the device restarts it', async () => {
  const { fork, spawned } = makeHarness();
  const client = new SpeechClient({ fork, env: {} });
  await client.transcribe(tone(1), req({ device: 'cpu' }));
  assert.strictEqual(spawned[0].opts.env.TRANSCRIBE_BACKENDS, 'cpu');
  await client.transcribe(tone(1), req({ device: 'auto' }));
  assert.strictEqual(spawned.length, 2);
  assert.ok(spawned[0].parent.killed);
  assert.ok(!('TRANSCRIBE_BACKENDS' in spawned[1].opts.env));
  client.stop();
});

test('speech-proc: a crash rejects what was waiting; on Auto the next process runs on the CPU', async () => {
  const hang = [];
  const { fork, spawned } = makeHarness((n) => (n === 0 ? { transcribe: () => new Promise((r) => hang.push(r)) } : new SpeechWorker(fake)));
  const client = new SpeechClient({ fork, env: {} });
  const p = client.transcribe(tone(1), req());
  await settle();
  spawned[0].parent.crash(3221225477);
  await assert.rejects(p, /stopped unexpectedly \(exit code 3221225477\)/);
  assert.strictEqual(client.wait.size, 0);
  assert.match(await client.transcribe(tone(1), req()), /fake transcript/);
  assert.strictEqual(spawned[1].opts.env.TRANSCRIBE_BACKENDS, 'cpu');
  client.resetDevice();
  client.stop();
  await client.transcribe(tone(1), req());
  assert.ok(!('TRANSCRIBE_BACKENDS' in spawned[2].opts.env));
  client.stop();
});

test('speech-proc: an idle process ends after the unload time, never during a recording', async () => {
  const { fork, spawned } = makeHarness();
  const client = new SpeechClient({ fork, idleMs: 20 });
  await client.begin(req());
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(!spawned[0].parent.killed, 'kept while recording');
  await client.feed(tone(1));
  await client.finish();
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(spawned[0].parent.killed, 'ended when idle');
  client.setIdle(Infinity);
  await client.transcribe(tone(1), req());
  await new Promise((r) => setTimeout(r, 60));
  assert.ok(!spawned[1].parent.killed, 'never: kept');
  assert.strictEqual(client.unload(), true);
  assert.ok(spawned[1].parent.killed, 'unload now');
  client.stop();
});

test('speech-proc: a stream gives previews while recording (streaming model) and the text at the end', async () => {
  const { fork } = makeHarness();
  const client = new SpeechClient({ fork });
  assert.deepStrictEqual(await client.begin(req({ modelPath: STREAMING })), { streaming: true, backend: 'CPU' });
  const u1 = await client.feed(tone(0.5));
  const u2 = await client.feed(tone(0.5));
  assert.ok(u2.revision > u1.revision);
  assert.deepStrictEqual(u2.preview, { committed: 'zzlive 2', tentative: 'zzmore' });
  assert.match(await client.finish(), /^fake streamed \d\.\d s CPU\.$/);
  await assert.rejects(client.feed(tone(0.1)), /stopped/);
  client.stop();
});

test('speech-proc: a model without streaming shows nothing until the end', async () => {
  const { fork } = makeHarness();
  const client = new SpeechClient({ fork });
  assert.deepStrictEqual(await client.begin(req()), { streaming: false, backend: 'CPU' });
  assert.strictEqual((await client.feed(tone(1))).preview, null);
  assert.match(await client.finish(), /^fake transcript 1\.\d s CPU\.$/);
  client.stop();
});

test('speech-proc: cancel throws the recording away; a hung process is ended', async () => {
  const { fork, spawned } = makeHarness((n) => (n === 0 ? { begin: async () => ({}), cancel: () => new Promise(() => {}) } : new SpeechWorker(fake)));
  const client = new SpeechClient({ fork });
  await client.begin(req());
  await client.cancel();
  assert.ok(spawned[0].parent.killed);
  await client.begin(req());
  await client.cancel();
  assert.ok(!spawned[1].parent.killed);
  client.stop();
});

test('speech-proc: a model that does not load in time, or a final text that does not come, ends the process with a clear error', async () => {
  const hung = () => new Promise(() => {});
  const { fork, spawned } = makeHarness((n) => (n === 0 ? { begin: hung, prepare: hung } : n === 1 ? { begin: async () => ({ streaming: false }), finish: hung } : new SpeechWorker(fake)));
  const client = new SpeechClient({ fork, timeouts: { load: 60, finish: 60, piece: 60 } });
  await assert.rejects(client.begin(req()), /took too long/);
  assert.ok(spawned[0].parent.killed);
  await client.begin(req());
  await assert.rejects(client.finish(), /took too long/);
  assert.ok(spawned[1].parent.killed);
  assert.match(await client.transcribe(tone(1), req()), /^fake transcript/);
  client.stop();
});

test('speech-proc: a dictation goes before audio-file pieces waiting in the engine', async () => {
  const order = [];
  const slow = () => new Promise((r) => setTimeout(r, 20));
  const { fork } = makeHarness(() => ({
    transcribe: async (pcm) => { order.push(`piece ${pcm.length}`); await slow(); return 'x'; },
    begin: async () => { order.push('begin'); return { streaming: false }; },
    feed: async () => { order.push('feed'); return null; },
  }));
  const client = new SpeechClient({ fork });
  const a = client.transcribe(new Float32Array(1), req());
  const b = client.transcribe(new Float32Array(2), req());
  await settle();
  // (both sent while the first piece is decoded)
  await Promise.all([client.begin(req()), client.feed(tone(0.1)), a, b]);
  assert.deepStrictEqual(order, ['piece 1', 'begin', 'feed', 'piece 2']);
  client.stop();
});

test('speech-proc: finishing an older recording leaves a newer begin active', async () => {
  const client = new SpeechClient(makeHarness());
  await client.begin(req());
  await client.feed(tone(1));
  const first = client.finish();
  await client.begin(req());
  assert.match(await first, /fake transcript/);
  await client.feed(tone(2));
  assert.match(await client.finish(), /2.0 s/);
  client.stop();
});

test('speech-proc: a queued piece gets its own deadline after finish or another piece', async () => {
  const slow = () => new Promise((resolve) => setTimeout(() => resolve('done'), 100));
  const { fork } = makeHarness(() => ({ begin: () => ({}), finish: slow, transcribe: slow }));
  const client = new SpeechClient({ fork, timeouts: { piece: 180, finish: 500 } });
  await client.begin(req());
  const file = () => client.transcribe(tone(0.1), req());
  assert.deepStrictEqual(await Promise.all([client.finish(), file(), file()]), ['done', 'done', 'done']);
  client.stop();
});

test('speech-proc: a file held by a stream starts its timer after cancel', async () => {
  const client = new SpeechClient({ ...makeHarness(), timeouts: { piece: 50 } });
  const opts = req({ modelPath: STREAMING });
  await client.begin(opts);
  const file = client.transcribe(tone(0.1), opts);
  await new Promise((r) => setTimeout(r, 100));
  await client.cancel();
  assert.match(await file, /fake transcript/);
  client.stop();
});

test('speech-proc: a hung feed releases the microphone for a new recording', async () => {
  const { fork, spawned } = makeHarness();
  const client = new SpeechClient({ fork, timeouts: { feed: 50 } });
  await client.begin(req());
  spawned[0].parent.postMessage = () => {};
  await assert.rejects(client.feed(tone(0.1)), /took too long/);
  assert.ok(spawned[0].parent.killed);
  await client.begin(req());
  await client.feed(tone(1));
  assert.match(await client.finish(), /fake transcript/);
  client.stop();
});
