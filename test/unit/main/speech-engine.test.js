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
