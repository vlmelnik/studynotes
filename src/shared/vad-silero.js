'use strict';
// Cuts a stream of 16 kHz microphone frames into phrases using speech
// probabilities from the Silero VAD v5 neural model. Pure JS (no Node or
// browser APIs): the decision logic (`probPhrases`) is separated from the
// ONNX runner (`createSileroRunner`) so both can be tested independently.

const RATE = 16000;
const FRAME_SAMPLES = 512; // 32 ms at 16 kHz (required by Silero VAD v5)
const CONTEXT_SAMPLES = 64; // 4 ms context prepended to each v5 frame
const BLOCK = FRAME_SAMPLES / RATE; // 0.032 s
const PAUSE = 1.2; // seconds of non-speech that end a phrase
const MAX_PHRASE = 25; // seconds; Whisper reads 30 s at once
const PRE_ROLL = 8; // blocks (~0.256 s) kept before speech onset
const START_PROB = 0.5; // probability >= this starts or resumes speech
const END_PROB = 0.35; // hysteresis: while voiced, stay voiced until prob < this

/**
 * Pinned Silero VAD v5 ONNX model from the official repository:
 * https://github.com/snakers4/silero-vad (MIT License)
 * Release v5.1.2, commit 6478567951ae5c9979ad7b234185b5515f4be7a1,
 * path src/silero_vad/data/silero_vad.onnx.
 */
const SILERO_VAD_MODEL = Object.freeze({
  file: 'silero_vad.onnx',
  version: 'v5.1.2',
  commit: '6478567951ae5c9979ad7b234185b5515f4be7a1',
  size: 2327524,
  sha256: '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f',
  sampleRate: RATE,
  frameSamples: FRAME_SAMPLES,
  contextSamples: CONTEXT_SAMPLES,
  stateShape: Object.freeze([2, 1, 128]),
});

/**
 * Pure probability-to-phrases cutter (no ONNX dependency).
 * `pushBlock(samples, prob)` -> `{ speaking, done: [Float32Array] }`
 * `flush(extraSamples?)` -> `Float32Array | null`
 * `partial()` -> `{ key, length, quiet, samples() } | null` (phrase in progress)
 * `notSpeech()` -> no-op (the neural classifier rejects fans/hum directly).
 */
function probPhrases({
  rate = RATE,
  pause = PAUSE,
  max = MAX_PHRASE,
  min = 0.2,
  startProb = START_PROB,
  endProb = END_PROB,
  preRoll = PRE_ROLL,
} = {}) {
  const blockSec = FRAME_SAMPLES / rate;
  const size = FRAME_SAMPLES;
  let pre = []; // non-speech blocks just before a phrase starts
  let cur = []; // blocks of the current phrase: { samples, prob, voiced }
  let len = 0;
  let quiet = 0;
  let inVoice = false;

  // Emit the first `count` blocks as one phrase; the rest begin the next one.
  const take = (count = cur.length) => {
    const head = cur.slice(0, count);
    cur = cur.slice(count);
    len = cur.reduce((n, b) => n + b.samples.length, 0);
    quiet = 0;
    inVoice = cur.length > 0 ? cur[cur.length - 1].voiced : false;
    const voicedSamples = head.reduce((n, b) => n + (b.voiced ? b.samples.length : 0), 0);
    return { head, phrase: voicedSamples / rate >= min ? concat(head.map((b) => b.samples)) : null };
  };

  // Where to cut a phrase that hit `max`: the 0.2 s window in its last 5 s
  // with the lowest sum of speech probabilities (the cleanest breath/pause).
  const leastSpeech = () => {
    const w = Math.ceil(0.2 / blockSec);
    let best = cur.length;
    let low = Infinity;
    for (let i = Math.max(1, cur.length - Math.ceil(5 / blockSec)); i + w <= cur.length; i++) {
      let score = 0;
      for (let k = i; k < i + w; k++) score += cur[k].prob;
      if (score < low) {
        low = score;
        best = i + (w >> 1);
      }
    }
    return best;
  };

  return {
    pushBlock(samples, prob) {
      const done = [];
      const p = Number.isFinite(prob) ? prob : 0;
      // Hysteresis: enter speech at >= startProb, remain voiced until < endProb.
      const voiced = inVoice ? p >= endProb : p >= startProb;
      inVoice = voiced;
      const b = { samples, prob: p, voiced };
      const used = cur.length > 0 || voiced;
      if (cur.length) {
        cur.push(b);
        len += samples.length;
        quiet = voiced ? 0 : quiet + samples.length;
        if (quiet / rate >= pause) {
          const { phrase } = take();
          if (phrase) done.push(phrase);
        } else if ((len + size) / rate > max) {
          const { phrase } = take(leastSpeech());
          if (phrase) done.push(phrase);
        }
      } else if (voiced) {
        for (const prev of pre) { cur.push(prev); len += prev.samples.length; }
        cur.push(b);
        len += samples.length;
      }
      if (used) pre = [];
      else {
        pre.push(b);
        if (pre.length > preRoll) pre.shift();
      }
      return { speaking: cur.length > 0, done };
    },
    // Silero VAD distinguishes fans/hum from speech directly without a scalar
    // loudness floor, so empty transcripts do not adjust thresholds here.
    notSpeech() {},
    // The phrase being spoken (with its pre-roll), or null; like vad.js.
    partial() {
      const blocks = cur;
      return blocks.length ? { key: blocks[0], length: len, quiet, samples: () => concat(blocks.map((b) => b.samples)) } : null;
    },
    flush(extraSamples) {
      if (cur.length && extraSamples && extraSamples.length) {
        cur.push({ samples: extraSamples, prob: 0, voiced: false });
      }
      pre = [];
      return cur.length ? take().phrase : null;
    },
    reset() {
      pre = [];
      cur = [];
      len = 0;
      quiet = 0;
      inVoice = false;
    },
  };
}

/**
 * Sample-stream cutter with the same shape as `src/shared/vad.js` `phrases()`,
 * backed by an async (or sync) `scoreBlock(block512) -> probability` function.
 */
function sileroPhrases(scoreBlock, opts = {}) {
  const cut = probPhrases(opts);
  let rest = new Float32Array(0);
  let speaking = false;

  return {
    async push(frame) {
      const done = [];
      const all = rest.length ? concat([rest, frame]) : frame;
      let i = 0;
      for (; i + FRAME_SAMPLES <= all.length; i += FRAME_SAMPLES) {
        const blk = all.slice(i, i + FRAME_SAMPLES);
        const prob = await scoreBlock(blk);
        const r = cut.pushBlock(blk, prob);
        speaking = r.speaking;
        for (const p of r.done) done.push(p);
      }
      rest = all.slice(i);
      return { level: rms(frame), speaking, done };
    },
    notSpeech(samples) {
      cut.notSpeech(samples);
    },
    flush() {
      const extra = rest;
      rest = new Float32Array(0);
      speaking = false;
      return cut.flush(extra);
    },
    reset() {
      rest = new Float32Array(0);
      speaking = false;
      cut.reset();
    },
  };
}

/**
 * Stateful Silero VAD v5 ONNX runner (runtime-agnostic: works with both
 * onnxruntime-web and onnxruntime-node). Manages the 64-sample context window,
 * the [2, 1, 128] LSTM state, scalar int64 sample rate tensor, and tensor disposal.
 */
function createSileroRunner({ session, Tensor, sampleRate = RATE }) {
  const context = new Float32Array(CONTEXT_SAMPLES);
  const state = new Float32Array(2 * 1 * 128);
  const inputBuf = new Float32Array(CONTEXT_SAMPLES + FRAME_SAMPLES);
  const srTensor = new Tensor('int64', BigInt64Array.from([BigInt(sampleRate)]), []);

  return {
    reset() {
      context.fill(0);
      state.fill(0);
    },
    async score(block512) {
      if (!block512 || block512.length !== FRAME_SAMPLES) {
        throw new Error(`Silero VAD expects ${FRAME_SAMPLES} samples, got ${block512 ? block512.length : 0}`);
      }
      inputBuf.set(context, 0);
      inputBuf.set(block512, CONTEXT_SAMPLES);
      context.set(block512.subarray(FRAME_SAMPLES - CONTEXT_SAMPLES));
      const inputTensor = new Tensor('float32', inputBuf, [1, CONTEXT_SAMPLES + FRAME_SAMPLES]);
      const stateTensor = new Tensor('float32', state, [2, 1, 128]);
      let out;
      try {
        out = await session.run({ input: inputTensor, state: stateTensor, sr: srTensor });
        state.set(out.stateN.data);
        return out.output.data[0];
      } finally {
        inputTensor.dispose?.();
        stateTensor.dispose?.();
        out?.output?.dispose?.();
        out?.stateN?.dispose?.();
      }
    },
    dispose() {
      srTensor.dispose?.();
    },
  };
}

function rms(a) {
  let e = 0;
  for (let i = 0; i < a.length; i++) e += a[i] * a[i];
  return Math.sqrt(e / Math.max(1, a.length));
}

function concat(parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

module.exports = {
  SILERO_VAD_MODEL,
  RATE,
  FRAME_SAMPLES,
  CONTEXT_SAMPLES,
  BLOCK,
  PAUSE,
  MAX_PHRASE,
  PRE_ROLL,
  START_PROB,
  END_PROB,
  probPhrases,
  sileroPhrases,
  createSileroRunner,
  rms,
  concat,
};
