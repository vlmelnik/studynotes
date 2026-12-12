'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { SpeechWorker } = require('../../../src/main/speech-engine');
const fake = require('../../../src/main/speech-fake');

const MODEL = 'C:/models/parakeet-ultra-Q8_0.gguf';
const STREAMING = 'C:/models/parakeet-unified-en-0.6b-Q8_0.gguf';
const VAD = 'C:/models/silero-vad-v6.2-F32.gguf';
const req = (o = {}) => ({ modelPath: MODEL, vadPath: VAD, device: 'auto', language: 'auto', filterSilence: true, removeFillers: true, streaming: true, ...o });
const tone = (sec, amp = 0.2) => Float32Array.from({ length: Math.round(sec * 16000) }, (_, i) => amp * Math.sin(i / 5));
const quiet = (sec) => new Float32Array(Math.round(sec * 16000));
const join = (...parts) => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

function withEnv(env, fn) {
  return async () => {
    const old = {};
    for (const k of Object.keys(env)) { old[k] = process.env[k]; process.env[k] = env[k]; }
    try { await fn(); } finally { for (const k of Object.keys(env)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
  };
}

test('engine: silence is filtered out before the model hears the audio', async () => {
  const w = new SpeechWorker(fake);
  const pcm = join(quiet(3), tone(2), quiet(3));
  const filtered = await w.transcribe(pcm, req());
  const raw = await w.transcribe(pcm, req({ filterSilence: false }));
  const secs = (t) => Number(/ (\d+\.\d) s/.exec(t)[1]);
  assert.ok(secs(filtered) >= 2 && secs(filtered) < 4, filtered);
  assert.strictEqual(secs(raw), 8, raw);
});

test('engine: a chosen language goes to the model in its own spelling; Auto sends none', async () => {
  const w = new SpeechWorker(fake);
  assert.match(await w.transcribe(tone(1), req({ language: 'de' })), / s de CPU\.$/);
  assert.match(await w.transcribe(tone(1), req({ language: 'auto' })), / s CPU\.$/);
});

test('engine: Auto falls back to the processor once when the graphics card fails, with the same audio', withEnv({ STUDYNOTES_SPEECH_FAKE_GPU: '1', STUDYNOTES_SPEECH_FAKE_GPU_FAIL: '1' }, async () => {
  const w = new SpeechWorker(fake);
  assert.deepStrictEqual(w.devices(), [{ name: 'Fake GPU', kind: 'vulkan' }]);
  assert.match(await w.transcribe(tone(1), req()), / CPU\.$/);
  // the model stays on the CPU from now on
  assert.strictEqual((await w.prepare(req())).backend, 'CPU');
  // a stream that fails mid-way goes on on the CPU with everything heard so far
  const s = new SpeechWorker(fake);
  await s.begin(req({ modelPath: STREAMING }));
  const update = await s.feed(tone(1));
  assert.deepStrictEqual(update.preview, { committed: 'zzlive 1', tentative: 'zzmore' });
  assert.match(await s.finish(), /^fake streamed 1\.\d s CPU\.$/);
  // a device the user picked reports the error
  const g = new SpeechWorker(fake);
  await assert.rejects(g.transcribe(tone(1), req({ device: 'gpu' })), /Fake GPU failure/);
}));

test('engine: "GPU" without a graphics card says so', async () => {
  const w = new SpeechWorker(fake);
  await assert.rejects(w.prepare(req({ device: 'gpu' })), /No graphics card/);
});

test('engine: streaming off uses the model offline; feed before begin is refused', async () => {
  const w = new SpeechWorker(fake);
  await assert.rejects(w.feed(tone(1)), /Start the recording/);
  assert.deepStrictEqual(await w.begin(req({ modelPath: STREAMING, streaming: false })), { streaming: false, backend: 'CPU' });
  assert.strictEqual((await w.feed(tone(1))).preview, null);
  assert.match(await w.finish(), /^fake transcript/);
});

test('engine: half the cores decode (at least two)', () => {
  const w = new SpeechWorker(fake);
  assert.ok(w.nThreads >= 2);
});

// ---- review fixes ----
const withHooks = (hooks, fn) => async () => {
  const old = { ...fake.hooks };
  Object.assign(fake.hooks, hooks);
  try { await fn(); } finally { for (const k of Object.keys(fake.hooks)) delete fake.hooks[k]; Object.assign(fake.hooks, old); }
};
const secsIn = (t) => [...t.matchAll(/fake transcript (\d+\.\d) s/g)].reduce((n, m) => n + Number(m[1]), 0);

test('engine: a repetition loop (OutputRepetition, a kind of OutputTruncated) splits the audio and keeps every word', withHooks({ repeatAbove: 12000 }, async () => {
  const w = new SpeechWorker(fake);
  const text = await w.transcribe(tone(2), req({ filterSilence: false }));
  assert.strictEqual(secsIn(text), 2, text);
  assert.ok(!/repeat/.test(text), text);
}));

test('engine: a loop that does not go away keeps the partial words, never the whole recording lost', withHooks({ repeatAbove: 0 }, async () => {
  const w = new SpeechWorker(fake);
  assert.match(await w.transcribe(tone(1), req({ filterSilence: false })), /partial words/);
  // the same in a dictation
  await w.begin(req({ filterSilence: false }));
  await w.feed(tone(1));
  assert.match(await w.finish(), /partial words/);
}));

test('engine: the error classes are checked with instanceof (the library\'s subclass names differ)', () => {
  const e = new fake.OutputRepetition('loop');
  assert.ok(e instanceof fake.OutputTruncated);
  assert.strictEqual(e.constructor.name, 'OutputRepetition');
});

test('engine: when decoding fails for good, the text already transcribed is kept', withHooks({}, async () => {
  const w = new SpeechWorker(fake);
  await w.begin(req({ modelPath: STREAMING, streaming: false }));
  // a model without long-form audio decodes piece by piece while recording
  for (let i = 0; i < 8; i++) await w.feed(join(tone(4), quiet(2)));
  const done = [...w.live.rec.texts];
  fake.hooks.failRun = () => true;
  const text = await w.finish();
  assert.ok(done.length > 0 && text.startsWith(done.join(' ').trim()), JSON.stringify([done, text]));
  // the next recording starts clean
  fake.hooks.failRun = null;
  await w.begin(req({ filterSilence: false }));
  await w.feed(tone(1));
  assert.match(await w.finish(), /^fake transcript 1\.0 s/);
}));

test('engine: a file waits for a live stream without switching Auto to CPU', withEnv({ STUDYNOTES_SPEECH_FAKE_GPU: '1' }, async () => {
  for (const device of ['cpu', 'auto', 'gpu']) {
    const w = new SpeechWorker(fake);
    const opts = req({ modelPath: STREAMING, device });
    const { backend } = await w.begin(opts);
    await w.feed(tone(1));
    const file = w.transcribe(tone(2), opts);
    assert.ok((await w.feed(tone(1))).preview);
    assert.strictEqual(await w.finish(), `fake streamed 2.0 s ${backend}.`);
    assert.strictEqual(await file, `fake transcript 2.0 s ${backend}.`);
    assert.strictEqual(w.autoCpu.size, 0);
  }
}));

test('engine: a file using another model leaves all the dictation audio intact', async () => {
  const w = new SpeechWorker(fake);
  await w.begin(req({ modelPath: STREAMING }));
  await w.feed(tone(1));
  const file = w.transcribe(tone(1), req());
  await w.feed(tone(1));
  assert.strictEqual(await w.finish(), 'fake streamed 2.0 s CPU.');
  assert.strictEqual(await file, 'fake transcript 1.0 s CPU.');
});

test('engine: Busy is never a graphics failure', withEnv({ STUDYNOTES_SPEECH_FAKE_GPU: '1' }, async () => {
  const w = new SpeechWorker(fake);
  await w.prepare(req());
  w.native.model.busy = true;
  await assert.rejects(w.transcribe(tone(1), req()), fake.Busy);
  assert.strictEqual(w.autoCpu.size, 0);
}));

test('engine: quiet speech gets gain before Silero and recognition, in files and dictation', withHooks({
  failRun: (pcm) => !pcm.some((sample) => Math.abs(sample) > 0.01),
}, async () => {
  const w = new SpeechWorker(fake);
  const pcm = tone(1, 0.002);
  const original = pcm.slice();
  assert.match(await w.transcribe(pcm, req()), /fake transcript/);
  await w.begin(req({ modelPath: STREAMING }));
  assert.ok((await w.feed(pcm)).preview);
  assert.match(await w.finish(), /fake streamed/);
  assert.deepStrictEqual(pcm, original);
  assert.match(await w.transcribe(pcm, req({ vadPath: null })), /fake transcript/);
  assert.strictEqual(await w.transcribe(tone(1, 0.00005), req()), '');
  assert.strictEqual(await w.transcribe(tone(1, 0.00005), req({ vadPath: null })), '');
}));

test('engine: Silero can keep speech below the fallback noise floor', async () => {
  const w = new SpeechWorker(fake);
  for (const filterSilence of [true, false]) {
    await w.begin(req({ filterSilence }));
    w.live.rec.vad.score = () => 0.9;
    await w.feed(tone(1, 0.00005));
    assert.match(await w.finish(), /fake transcript/);
  }
});

test('engine: noise in which Silero hears nobody gives no words, also without the speech filter', async () => {
  const w = new SpeechWorker(fake);
  await w.begin(req({ filterSilence: false }));
  w.live.rec.vad.score = () => 0.01;
  await w.feed(tone(3, 0.01)); // well above the noise floor
  assert.strictEqual(await w.finish(), '');
});

test('engine: silence gives no words, also without the speech filter (Whisper invents text for silence)', async () => {
  const w = new SpeechWorker(fake);
  assert.strictEqual(await w.transcribe(quiet(3), req({ vadPath: null })), '');
  assert.strictEqual(await w.transcribe(quiet(3), req({ filterSilence: false })), '');
  const hum = Float32Array.from({ length: 48000 }, (_, i) => 0.001 * Math.sin(i / 3));
  assert.strictEqual(await w.transcribe(hum, req({ vadPath: null })), '');
  assert.match(await w.transcribe(join(quiet(1), tone(1)), req({ vadPath: null })), /^fake transcript/);
  await w.begin(req({ vadPath: null }));
  await w.feed(quiet(2));
  assert.strictEqual(await w.finish(), '');
});

test('engine: after a failed finish the next recording can fall back to the processor again', withEnv({ STUDYNOTES_SPEECH_FAKE_GPU: '1', STUDYNOTES_SPEECH_FAKE_GPU_FAIL: '1' }, withHooks({}, async () => {
  const w = new SpeechWorker(fake);
  await w.begin(req({ modelPath: STREAMING }));
  await w.feed(tone(1)); // fails on the GPU, goes on on the CPU
  fake.hooks.failFinalize = () => true;
  await w.finish().catch(() => null); // (fails, or keeps the words heard so far)
  fake.hooks.failFinalize = null;
  // another model, again on the graphics card first
  await w.begin(req({ filterSilence: false }));
  await w.feed(tone(1));
  assert.match(await w.finish(), / CPU\.$/);
})));
