'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  SILERO_VAD_MODEL,
  RATE,
  FRAME_SAMPLES,
  CONTEXT_SAMPLES,
  PAUSE,
  MAX_PHRASE,
  PRE_ROLL,
  START_PROB,
  END_PROB,
  probPhrases,
  sileroPhrases,
  createSileroRunner,
} = require('../../../src/shared/vad-silero');

// Helper: make a 512-sample block filled with a tag value so sample identity can be checked.
function block(tag = 0, len = FRAME_SAMPLES) {
  const b = new Float32Array(len);
  b.fill(tag);
  return b;
}

// Feed a list of [count, prob, tag] segments into probPhrases and collect phrases.
function runProbs(segments, opts = {}) {
  const cut = probPhrases(opts);
  const done = [];
  let lastSpeaking = false;
  for (const [count, prob, tag = prob] of segments) {
    for (let i = 0; i < count; i++) {
      const r = cut.pushBlock(block(tag), prob);
      lastSpeaking = r.speaking;
      for (const p of r.done) done.push(p);
    }
  }
  const tail = cut.flush();
  if (tail) done.push(tail);
  return { done, lastSpeaking };
}

const sec = (p) => p.length / RATE;
const blocksFor = (seconds) => Math.ceil(seconds * RATE / FRAME_SAMPLES);

test('silero-vad: model metadata matches bundled assets/models/silero_vad.onnx', () => {
  assert.equal(SILERO_VAD_MODEL.file, 'silero_vad.onnx');
  assert.equal(SILERO_VAD_MODEL.sampleRate, 16000);
  assert.equal(SILERO_VAD_MODEL.frameSamples, 512);
  assert.equal(SILERO_VAD_MODEL.contextSamples, 64);
  assert.match(SILERO_VAD_MODEL.sha256, /^[0-9a-f]{64}$/);
  const file = path.join(__dirname, '..', '..', '..', 'assets', 'models', SILERO_VAD_MODEL.file);
  const bytes = fs.readFileSync(file);
  assert.equal(bytes.length, SILERO_VAD_MODEL.size);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), SILERO_VAD_MODEL.sha256);
});

test('silero-vad: silence, hum and sub-threshold blips emit zero phrases', () => {
  // Pure low probabilities (silence/hum)
  assert.equal(runProbs([[300, 0.02]]).done.length, 0);
  // Fluctuating background noise that stays under START_PROB (0.5)
  const hum = [[50, 0.1], [20, 0.45], [50, 0.2], [15, 0.49], [100, 0.05]];
  assert.equal(runProbs(hum).done.length, 0);
  // Very short click above threshold (< min = 0.2 s, i.e. < 7 blocks)
  assert.equal(runProbs([[10, 0.01], [3, 0.9], [60, 0.01]]).done.length, 0);
});

test('silero-vad: pause >= 1.2 s splits phrases; shorter pauses stay one phrase', () => {
  assert.equal(PAUSE, 1.2);
  const speech = blocksFor(2.0);
  const shortGap = Math.floor(1.0 * RATE / FRAME_SAMPLES); // ~1.0 s < 1.2 s
  const longGap = blocksFor(1.3); // >= 1.2 s

  const merged = runProbs([[10, 0.01], [speech, 0.9], [shortGap, 0.02], [speech, 0.85], [longGap, 0.01]]);
  assert.equal(merged.done.length, 1);
  assert.ok(sec(merged.done[0]) >= 5.0, `merged phrase too short: ${sec(merged.done[0])}`);

  const split = runProbs([[10, 0.01], [speech, 0.9], [longGap, 0.02], [speech, 0.85], [longGap, 0.01]]);
  assert.equal(split.done.length, 2);
  assert.ok(sec(split.done[0]) >= 2.0 + PAUSE - 0.05);
  assert.ok(sec(split.done[1]) >= 2.0 + PAUSE - 0.05);
});

test('silero-vad: hysteresis keeps voiced on dips >= END_PROB and ignores pause blips < START_PROB', () => {
  assert.equal(START_PROB, 0.5);
  assert.equal(END_PROB, 0.35);
  // While speaking, a 1.5 s stretch at prob 0.40 (>= 0.35, < 0.5) stays voiced and must NOT split.
  const hold = runProbs([
    [10, 0.01],
    [blocksFor(1.0), 0.85],
    [blocksFor(1.5), 0.40],
    [blocksFor(1.0), 0.85],
    [blocksFor(1.4), 0.02],
  ]);
  assert.equal(hold.done.length, 1, 'mid-speech dip above END_PROB must not trigger pause split');

  // Once below END_PROB (0.35), brief noise blips at 0.42 (< START_PROB 0.5) must NOT reset the pause timer.
  const blip = runProbs([
    [10, 0.01],
    [blocksFor(1.5), 0.9],
    [blocksFor(0.6), 0.05],
    [blocksFor(0.3), 0.42],
    [blocksFor(0.6), 0.05],
    [blocksFor(1.5), 0.9],
    [blocksFor(1.4), 0.02],
  ]);
  assert.equal(blip.done.length, 2, 'pause blip below START_PROB must not prevent pause split');
});

test('silero-vad: pre-roll keeps up to PRE_ROLL blocks before speech onset', () => {
  const cut = probPhrases();
  // Push 20 non-speech blocks tagged 1..20, then speech tagged 100, then pause tagged 200
  for (let i = 1; i <= 20; i++) cut.pushBlock(block(i), 0.01);
  const done = [];
  for (let i = 0; i < blocksFor(1.0); i++) done.push(...cut.pushBlock(block(100), 0.9).done);
  for (let i = 0; i < blocksFor(1.4); i++) done.push(...cut.pushBlock(block(200), 0.01).done);
  assert.equal(done.length, 1);
  const phrase = done[0];
  // First block in phrase must be block #(20 - PRE_ROLL + 1) = 13
  assert.equal(phrase[0], 20 - PRE_ROLL + 1);
  // Last pre-roll block is block #20
  assert.equal(phrase[(PRE_ROLL - 1) * FRAME_SAMPLES], 20);
  // First voiced block starts immediately after PRE_ROLL blocks
  assert.equal(phrase[PRE_ROLL * FRAME_SAMPLES], 100);
});

test('silero-vad: MAX_PHRASE cuts at the least-speech window in the last 5 s with zero sample loss', () => {
  assert.equal(MAX_PHRASE, 25);
  // 22 s speech (prob 0.95), 0.35 s breath dip (prob 0.05, tagged 7), 15 s speech (prob 0.95), flushed at end
  const b1 = Math.round(22 * RATE / FRAME_SAMPLES);
  const bDip = Math.round(0.35 * RATE / FRAME_SAMPLES);
  const b2 = Math.round(15 * RATE / FRAME_SAMPLES);
  const { done } = runProbs([
    [b1, 0.95, 1],
    [bDip, 0.05, 7],
    [b2, 0.95, 2],
  ]);
  assert.equal(done.length, 2);
  for (const p of done) assert.ok(sec(p) <= MAX_PHRASE + 0.05, `cap exceeded: ${sec(p).toFixed(2)} s`);
  // Cut should land right in the 0.35 s breath around 22.17 s
  assert.ok(Math.abs(sec(done[0]) - 22.17) < 0.35, `expected cut near 22.17 s, got ${sec(done[0]).toFixed(2)} s`);
  // Zero sample loss across the cut
  const expectedSamples = (b1 + bDip + b2) * FRAME_SAMPLES;
  assert.equal(done[0].length + done[1].length, expectedSamples);
});

test('silero-vad: flush emits in-progress phrase, drops short bursts, and resets cleanly', async () => {
  const scores = [0.01, 0.01, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9, 0.9];
  let idx = 0;
  const cut = sileroPhrases(async () => scores[idx++] ?? 0.9);
  // Feed 10 blocks + 200 trailing samples (non-multiple of 512)
  const audio = new Float32Array(10 * FRAME_SAMPLES + 200).fill(0.1);
  const r = await cut.push(audio);
  assert.equal(r.speaking, true);
  assert.ok(r.level > 0.09);
  assert.equal(r.done.length, 0);
  const tail = cut.flush();
  assert.ok(tail, 'flush must return in-progress phrase');
  assert.equal(tail.length, audio.length, 'flush must include trailing partial samples');
  assert.equal(cut.flush(), null, 'second flush returns null');

  // Short burst (< min = 0.2 s) returns null on flush
  const shortCut = sileroPhrases(async () => 0.9);
  await shortCut.push(new Float32Array(2 * FRAME_SAMPLES).fill(0.1));
  assert.equal(shortCut.flush(), null);
});

test('silero-vad: sileroPhrases handles irregular chunk sizes and notSpeech is a safe no-op', async () => {
  const totalBlocks = blocksFor(1.0) + blocksFor(1.4);
  const speechBlocks = blocksFor(1.0);
  let seenBlocks = 0;
  const cut = sileroPhrases(async (b) => {
    assert.equal(b.length, FRAME_SAMPLES);
    return seenBlocks++ < speechBlocks ? 0.9 : 0.01;
  });
  const stream = new Float32Array(totalBlocks * FRAME_SAMPLES).fill(0.05);
  const done = [];
  // Push in irregular 300-sample frames
  for (let i = 0; i < stream.length; i += 300) {
    const r = await cut.push(stream.subarray(i, Math.min(stream.length, i + 300)));
    done.push(...r.done);
  }
  assert.equal(seenBlocks, totalBlocks);
  assert.equal(done.length, 1);
  // Calling notSpeech must not throw or suppress a subsequent phrase
  assert.doesNotThrow(() => cut.notSpeech(done[0]));
  seenBlocks = 0;
  const done2 = [];
  for (let i = 0; i < stream.length; i += 4096) {
    const r = await cut.push(stream.subarray(i, Math.min(stream.length, i + 4096)));
    done2.push(...r.done);
  }
  assert.equal(done2.length, 1);
});

test('silero-vad: createSileroRunner manages 64-sample context, state, sr, reset, and tensor disposal', async () => {
  const created = [];
  class FakeTensor {
    constructor(type, data, dims) {
      this.type = type;
      this.data = data;
      this.dims = dims;
      this.disposed = false;
      created.push(this);
    }
    dispose() { this.disposed = true; }
  }
  const calls = [];
  let failNext = false;
  const session = {
    async run(feeds) {
      calls.push({
        input: Float32Array.from(feeds.input.data),
        inputDims: feeds.input.dims,
        state: Float32Array.from(feeds.state.data),
        stateDims: feeds.state.dims,
        sr: feeds.sr.data[0],
        srDims: feeds.sr.dims,
      });
      if (failNext) throw new Error('boom');
      const nextState = new Float32Array(2 * 1 * 128).fill(calls.length);
      return {
        output: new FakeTensor('float32', Float32Array.from([0.75]), [1, 1]),
        stateN: new FakeTensor('float32', nextState, [2, 1, 128]),
      };
    },
  };
  const runner = createSileroRunner({ session, Tensor: FakeTensor });
  const b1 = new Float32Array(FRAME_SAMPLES);
  for (let i = 0; i < FRAME_SAMPLES; i++) b1[i] = i + 1;
  const p1 = await runner.score(b1);
  assert.equal(p1, 0.75);
  assert.deepEqual(calls[0].inputDims, [1, CONTEXT_SAMPLES + FRAME_SAMPLES]);
  assert.deepEqual(calls[0].stateDims, [2, 1, 128]);
  assert.equal(calls[0].sr, 16000n);
  assert.deepEqual(calls[0].srDims, []);
  // First call has zero context and zero state
  assert.equal(calls[0].input[0], 0);
  assert.equal(calls[0].input[CONTEXT_SAMPLES - 1], 0);
  assert.equal(calls[0].input[CONTEXT_SAMPLES], 1);
  assert.equal(calls[0].state[0], 0);

  // Second call carries last 64 samples of b1 as context and updated state (=1)
  const b2 = new Float32Array(FRAME_SAMPLES).fill(99);
  await runner.score(b2);
  assert.equal(calls[1].input[0], FRAME_SAMPLES - CONTEXT_SAMPLES + 1);
  assert.equal(calls[1].input[CONTEXT_SAMPLES - 1], FRAME_SAMPLES);
  assert.equal(calls[1].input[CONTEXT_SAMPLES], 99);
  assert.equal(calls[1].state[0], 1);

  // Reset zeroes context and state again
  runner.reset();
  await runner.score(b2);
  assert.equal(calls[2].input[0], 0);
  assert.equal(calls[2].state[0], 0);

  // Input tensors are disposed even when session.run throws
  failNext = true;
  const beforeErr = created.length;
  await assert.rejects(runner.score(b2), /boom/);
  assert.ok(created.slice(beforeErr).every((t) => t.disposed));

  // Dispose releases the persistent sr tensor too
  runner.dispose();
  assert.ok(created.every((t) => t.disposed));
});

test('vad-silero: the phrase being spoken can be read, with its pre-roll, before it ends', () => {
  const { probPhrases } = require('../../../src/shared/vad-silero');
  const cut = probPhrases();
  const blocks = (n, prob, value) => { const done = []; for (let i = 0; i < n; i++) done.push(...cut.pushBlock(new Float32Array(512).fill(value), prob).done); return done; };
  blocks(20, 0.02, 0.1);
  assert.strictEqual(cut.partial(), null);
  blocks(30, 0.9, 0.2);
  const first = cut.partial();
  assert.strictEqual(first.length, 38 * 512, '30 blocks of speech after 8 of pre-roll');
  const audio = first.samples();
  assert.strictEqual(audio.length, first.length);
  assert.ok(audio[0] < 0.15 && audio.at(-1) > 0.15);
  blocks(10, 0.02, 0.1);
  assert.strictEqual(cut.partial().key, first.key);
  assert.strictEqual(cut.partial().quiet, 10 * 512);
  assert.strictEqual(blocks(40, 0.02, 0.1).length, 1);
  assert.strictEqual(cut.partial(), null);
});
