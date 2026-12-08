'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const loadVadWeb = () => import('../../../src/renderer/vad-web.js');
const loadVadClient = () => import('../../../src/renderer/vad-client.js');

const R = 16000;
const F = 4096; // 8 blocks of 512 samples (0.256 s)

function makeTone(sec, amp = 0.05) {
  const n = Math.round(sec * R);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * 220 * i / R);
  return out;
}

function makeFakeWorker(handler) {
  return () => {
    const w = {
      terminated: false,
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(msg) {
        queueMicrotask(async () => {
          if (w.terminated) return;
          try {
            const result = await handler(msg, w);
            if (!w.terminated) w.onmessage?.({ data: { id: msg.id, result } });
          } catch (err) {
            if (!w.terminated) w.onmessage?.({ data: { id: msg.id, error: String(err && err.message || err) } });
          }
        });
      },
      terminate() { w.terminated = true; },
    };
    return w;
  };
}

test('vad-web: verifyVadModelBytes checks exact size and SHA-256', async () => {
  const { verifyVadModelBytes, VAD_MODEL_ERROR } = await loadVadWeb();
  const bytes = new Uint8Array([10, 20, 30, 40, 50]);
  const model = { size: 5, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  assert.equal(await verifyVadModelBytes(bytes, { model }), bytes);
  const bad = Uint8Array.from(bytes); bad[1] ^= 1;
  await assert.rejects(verifyVadModelBytes(bad, { model }), { message: VAD_MODEL_ERROR });
  await assert.rejects(verifyVadModelBytes(bytes.subarray(1), { model }), { message: VAD_MODEL_ERROR });
  await assert.rejects(verifyVadModelBytes(null, { model }), { message: VAD_MODEL_ERROR });
});

test('vad-client: uses energy fallback while loading, then switches cleanly to Silero when ready', async () => {
  const { createDictationCutter } = await loadVadClient();
  let resolveReady;
  const readyPromise = new Promise((r) => { resolveReady = r; });
  let scoreCalls = 0;
  const vadClient = {
    prepare: () => readyPromise,
    score: async (samples) => {
      scoreCalls++;
      // Return low probabilities (non-speech) for every 512-sample block
      return new Float32Array(samples.length / 512).fill(0.02);
    },
  };

  const done = [];
  const states = [];
  const cut = createDictationCutter({ rate: R, vadClient, onDone: (p) => done.push(p), onState: (s) => states.push(s) });

  assert.equal(cut.mode, 'energy');
  // Push quiet frame while Silero is still loading -> handled by energy fallback
  cut.push(new Float32Array(F));
  assert.equal(cut.mode, 'energy');
  assert.equal(scoreCalls, 0);

  // Now Silero finishes loading while energy cutter is idle -> switches immediately
  resolveReady(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut.mode, 'silero');

  // Loud hum frame would trigger energy cutter, but Silero returns 0.02 -> stays silent
  cut.push(makeTone(0.512, 0.05));
  await cut.flush();
  assert.ok(scoreCalls >= 1);
  assert.equal(done.length, 0);
});

test('vad-client: waits for an in-progress energy phrase to finish before switching to Silero', async () => {
  const { createDictationCutter } = await loadVadClient();
  let resolveReady;
  const readyPromise = new Promise((r) => { resolveReady = r; });
  const vadClient = {
    prepare: () => readyPromise,
    score: async (samples) => new Float32Array(samples.length / 512).fill(0.01),
  };

  const done = [];
  const cut = createDictationCutter({ rate: R, vadClient, onDone: (p) => done.push(p) });

  // Start speaking on energy fallback
  const speech = makeTone(1.0, 0.05);
  for (let i = 0; i < speech.length; i += F) cut.push(speech.subarray(i, Math.min(speech.length, i + F)));
  assert.equal(cut.mode, 'energy');

  // Silero becomes ready mid-phrase: must stay on energy until this phrase ends
  resolveReady(true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut.mode, 'energy');

  // Feed 1.5 s of silence so energy cutter emits the phrase, then switches to Silero
  const silence = new Float32Array(Math.round(1.5 * R));
  for (let i = 0; i < silence.length; i += F) cut.push(silence.subarray(i, Math.min(silence.length, i + F)));
  assert.equal(done.length, 1);
  assert.equal(cut.mode, 'silero');
});

test('vad-client: falls back to energy cutter when Silero fails to load or crashes mid-session', async () => {
  const { createDictationCutter } = await loadVadClient();
  // Case 1: prepare rejects
  const done1 = [];
  const cut1 = createDictationCutter({
    rate: R,
    vadClient: { prepare: () => Promise.reject(new Error('bad hash')), score: async () => new Float32Array(0) },
    onDone: (p) => done1.push(p),
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut1.mode, 'energy');
  const clip = new Float32Array(R * 3);
  clip.set(makeTone(1.0, 0.05), 0);
  for (let i = 0; i < clip.length; i += F) cut1.push(clip.subarray(i, Math.min(clip.length, i + F)));
  await cut1.flush();
  assert.equal(done1.length, 1, 'energy fallback still cuts phrases when Silero fails to load');

  // Case 2: score rejects mid-session
  let calls = 0;
  const done2 = [];
  const cut2 = createDictationCutter({
    rate: R,
    vadClient: {
      prepare: () => Promise.resolve(true),
      score: async (samples) => {
        if (++calls === 2) throw new Error('wasm crashed');
        return new Float32Array(samples.length / 512).fill(0.9);
      },
    },
    onDone: (p) => done2.push(p),
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut2.mode, 'silero');
  cut2.push(makeTone(0.512, 0.05));
  cut2.push(makeTone(0.512, 0.05)); // triggers score #2 failure
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(cut2.mode, 'energy', 'mid-session failure falls back to energy');
  // Subsequent frames are processed by energy cutter without throwing
  for (let i = 0; i < clip.length; i += F) cut2.push(clip.subarray(i, Math.min(clip.length, i + F)));
  await cut2.flush();
  assert.ok(done2.length >= 1);
});

test('vad-client: createVadClient initializes once, resets per session, scores blocks, and disposes', async () => {
  const { createVadClient } = await loadVadClient();
  const ops = [];
  const client = createVadClient({
    createWorker: makeFakeWorker((msg) => {
      ops.push(msg.op);
      if (msg.op === 'init' || msg.op === 'reset') return true;
      if (msg.op === 'score') return new Float32Array(msg.samples.length / 512).fill(0.8);
      throw new Error('unexpected op ' + msg.op);
    }),
    idleMs: 60_000,
  });

  await client.prepare();
  const probs = await client.score(new Float32Array(F));
  assert.equal(probs.length, 8);
  assert.ok(Math.abs(probs[0] - 0.8) < 1e-6);
  // Second prepare reuses warm worker and sends reset without re-init
  await client.prepare();
  assert.deepEqual(ops, ['init', 'score', 'reset']);
  client.dispose();
});

test('vad-client: flush waits for in-flight Silero scoring and emits the pending phrase', async () => {
  const { createDictationCutter } = await loadVadClient();
  let releaseScore;
  const vadClient = {
    prepare: () => Promise.resolve(true),
    score: (samples) => new Promise((resolve) => {
      releaseScore = () => resolve(new Float32Array(samples.length / 512).fill(0.95));
    }),
  };
  const done = [];
  const cut = createDictationCutter({ rate: R, vadClient, onDone: (p) => done.push(p) });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut.mode, 'silero');

  // Push 0.512 s of speech (> min 0.2 s) and immediately call flush() while score is in flight
  cut.push(makeTone(0.512, 0.05));
  const flushPromise = cut.flush();
  await Promise.resolve();
  releaseScore();
  const flushed = await flushPromise;
  assert.ok(flushed, 'in-flight Silero audio must be emitted on flush');
  assert.equal(done.length, 1);
  assert.equal(done[0].length, 8192);
});

// Continuous loud speech: every sample must come out exactly once, whatever
// happens to Silero mid-session (the audio it had not scored goes to the
// energy cutter).
async function samplesThroughFallback(score) {
  const { createDictationCutter } = await loadVadClient();
  const done = [];
  const cut = createDictationCutter({ rate: R, vadClient: { prepare: () => Promise.resolve(true), score }, onDone: (p) => done.push(p) });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cut.mode, 'silero');
  const clip = makeTone(7, 0.05);
  for (let i = 0; i < clip.length; i += 1000) cut.push(clip.subarray(i, Math.min(clip.length, i + 1000))); // odd block size
  return { cut, done, clip };
}

test('vad-client: no audio is lost when Silero fails with chunks still queued', async () => {
  let calls = 0;
  const { cut, done, clip } = await samplesThroughFallback(async (samples) => {
    if (++calls === 3) throw new Error('wasm crashed');
    return new Float32Array(samples.length / 512).fill(0.9);
  });
  await cut.flush();
  assert.equal(cut.mode, 'energy');
  assert.equal(done.reduce((n, p) => n + p.length, 0), clip.length);
});

test('vad-client: no audio is lost when the Silero backlog cap switches to energy', async () => {
  const held = [];
  const { cut, done, clip } = await samplesThroughFallback((samples) => new Promise((resolve) => {
    held.push(() => resolve(new Float32Array(samples.length / 512).fill(0.9)));
  }));
  assert.equal(cut.mode, 'energy', 'backlog cap reached');
  held.forEach((release) => release());
  await new Promise((r) => setTimeout(r, 10));
  await cut.flush();
  assert.equal(done.reduce((n, p) => n + p.length, 0), clip.length);
});

test('vad-client: partial() reads the phrase of whichever cutter is at work', async () => {
  const { createDictationCutter } = await loadVadClient();
  const energy = createDictationCutter({ rate: R });
  assert.equal(energy.partial(), null);
  for (let i = 0; i < 8; i++) energy.push(makeTone(F / R));
  assert.ok(energy.partial().length > R);
  energy.discard();
  assert.equal(energy.partial(), null);

  const silero = createDictationCutter({ rate: R, vadClient: { prepare: async () => true, score: async (s) => new Float32Array(s.length / 512).fill(0.9) } });
  await new Promise((r) => setImmediate(r));
  assert.equal(silero.mode, 'silero');
  for (let i = 0; i < 8; i++) silero.push(makeTone(F / R));
  await new Promise((r) => setImmediate(r));
  assert.equal(silero.partial().length, 8 * F);
});
