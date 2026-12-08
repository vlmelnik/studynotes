'use strict';
// Integration test that runs the real pinned Silero VAD v5 ONNX model through
// onnxruntime-web (single-threaded WASM, the same runtime used in the renderer)
// on synthetic noise/hum and speech clips.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const ort = require('onnxruntime-web/wasm');
const {
  SILERO_VAD_MODEL,
  RATE,
  FRAME_SAMPLES,
  sileroPhrases,
  createSileroRunner,
} = require('../../../src/shared/vad-silero');

const MODEL_PATH = path.join(__dirname, '..', '..', '..', 'assets', 'models', SILERO_VAD_MODEL.file);
const ORT_DIST_URL = pathToFileURL(path.join(__dirname, '..', '..', '..', 'node_modules', 'onnxruntime-web', 'dist') + path.sep).href;

// Seeded PRNG for deterministic noise signals
function makeRnd(seed) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647 - 0.5);
}

function makeHum(sec, level = 0.03) {
  const rnd = makeRnd(3);
  const out = new Float32Array(Math.round(sec * RATE));
  for (let i = 0; i < out.length; i++) {
    out[i] = rnd() * level * 0.5 * Math.sqrt(12)
      + level * 0.85 * (Math.sin(2 * Math.PI * 50 * i / RATE) + Math.sin(2 * Math.PI * 100 * i / RATE));
  }
  return out;
}

function makePink(sec, level = 0.03) {
  const rnd = makeRnd(5);
  const out = new Float32Array(Math.round(sec * RATE));
  let y = 0, e = 0;
  for (let i = 0; i < out.length; i++) {
    y = 0.98 * y + 0.02 * rnd() * Math.sqrt(12);
    out[i] = y;
    e += y * y;
  }
  const scale = level / Math.sqrt(e / out.length);
  for (let i = 0; i < out.length; i++) out[i] *= scale;
  return out;
}

// Formant-filtered glottal voice: neutral, deterministic, OS-independent speech-like clip.
function makeFormantSpeech(sec) {
  const n = Math.round(sec * RATE);
  const out = new Float32Array(n);
  const vowels = [
    [730, 80, 1090, 100, 2440, 120],
    [530, 60, 1840, 90, 2480, 120],
    [270, 50, 2290, 90, 3010, 120],
    [570, 70, 840, 80, 2410, 120],
    [660, 70, 1720, 90, 2410, 120],
    [440, 60, 1020, 80, 2240, 120],
  ];
  const rnd = makeRnd(42);
  let phase = 0, prevGlot = 0;
  const y1 = [0, 0, 0], y2 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const f0 = 130 + 30 * Math.sin(2 * Math.PI * 1.7 * t) + 12 * Math.sin(2 * Math.PI * 4.3 * t);
    phase += f0 / RATE;
    if (phase >= 1) phase -= 1;
    const glot = phase < 0.45 ? Math.sin(Math.PI * phase / 0.45) : 0;
    const dglot = (glot - prevGlot) + 0.04 * rnd();
    prevGlot = glot;
    const syll = 0.25 + 0.75 * Math.pow(Math.abs(Math.sin(Math.PI * 3.8 * t)), 0.45);
    const v = vowels[Math.floor(t * 4.5) % vowels.length];
    let x = dglot * syll;
    for (let k = 0; k < 3; k++) {
      const F = v[k * 2], B = v[k * 2 + 1];
      const r = Math.exp(-Math.PI * B / RATE);
      const a1 = -2 * r * Math.cos(2 * Math.PI * F / RATE);
      const a2 = r * r;
      const y = (1 + a1 + a2) * x - a1 * y1[k] - a2 * y2[k];
      y2[k] = y1[k]; y1[k] = y;
      x = y;
    }
    out[i] = x;
  }
  let peak = 0;
  for (let i = 0; i < n; i++) if (Math.abs(out[i]) > peak) peak = Math.abs(out[i]);
  for (let i = 0; i < n; i++) out[i] = (out[i] / (peak || 1)) * 0.35;
  return out;
}

function concat(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function readPcm16Wav(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const sz = buf.readUInt32LE(off + 4);
    if (id === 'data') {
      const n = Math.floor(Math.min(sz, buf.length - off - 8) / 2);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = buf.readInt16LE(off + 8 + i * 2) / 32768;
      return out;
    }
    off += 8 + sz + (sz & 1);
  }
  throw new Error('WAV data chunk not found');
}

// Synthesise a neutral English sentence via Windows SAPI to a temp WAV (never committed).
function synthesizeWindowsSapi() {
  if (process.platform !== 'win32') return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-vad-sapi-'));
  const wavPath = path.join(dir, 'speech.wav');
  try {
    const ps = [
      'Add-Type -AssemblyName System.Speech;',
      '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      '$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono);',
      `$s.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}', $f);`,
      "$s.Speak('The quick brown fox jumps over the lazy dog.');",
      '$s.Dispose();',
    ].join(' ');
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'ignore', timeout: 15000 });
    return readPcm16Wav(wavPath);
  } catch {
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runCutter(runner, samples) {
  runner.reset();
  const cut = sileroPhrases((b) => runner.score(b));
  const done = [];
  for (let i = 0; i < samples.length; i += 4096) {
    const r = await cut.push(samples.subarray(i, Math.min(samples.length, i + 4096)));
    done.push(...r.done);
  }
  const tail = cut.flush();
  if (tail) done.push(tail);
  return done;
}

test('silero-vad real ONNX (onnxruntime-web WASM): silence/hum/pink -> 0 phrases; speech -> phrase; well under real time', async () => {
  const bytes = fs.readFileSync(MODEL_PATH);
  assert.equal(bytes.length, SILERO_VAD_MODEL.size);
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), SILERO_VAD_MODEL.sha256);

  ort.env.wasm.wasmPaths = ORT_DIST_URL;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  const runner = createSileroRunner({ session, Tensor: ort.Tensor });
  try {
    // 1. Silence, 50+100 Hz hum, pink noise, and pure 330 Hz tone must produce zero phrases
    assert.equal((await runCutter(runner, new Float32Array(RATE * 4))).length, 0, 'silence -> 0 phrases');
    assert.equal((await runCutter(runner, makeHum(4, 0.03))).length, 0, '50+100 Hz hum -> 0 phrases');
    assert.equal((await runCutter(runner, makePink(4, 0.03))).length, 0, 'pink noise -> 0 phrases');
    const sine = new Float32Array(RATE * 3);
    for (let i = 0; i < sine.length; i++) sine[i] = 0.25 * Math.sin(2 * Math.PI * 330 * i / RATE);
    assert.equal((await runCutter(runner, sine)).length, 0, 'pure 330 Hz tone -> 0 phrases');

    // 2. Neutral speech-like clip (formant speech + pause) must produce one phrase
    const formantClip = concat(new Float32Array(RATE), makeFormantSpeech(2.0), new Float32Array(Math.round(RATE * 1.5)));
    const formantOut = await runCutter(runner, formantClip);
    assert.equal(formantOut.length, 1, `formant speech should emit 1 phrase, got ${formantOut.length}`);
    assert.ok(formantOut[0].length / RATE >= 1.5, `formant phrase too short: ${(formantOut[0].length / RATE).toFixed(2)} s`);

    // 3. Real Windows SAPI speech clip when available on Windows
    const sapi = synthesizeWindowsSapi();
    if (sapi) {
      const sapiClip = concat(new Float32Array(RATE), sapi, new Float32Array(Math.round(RATE * 1.5)));
      const sapiOut = await runCutter(runner, sapiClip);
      assert.ok(sapiOut.length >= 1, `SAPI speech should emit >= 1 phrase, got ${sapiOut.length}`);
    }

    // 4. Speed check: 100 frames (3.2 s of audio) must stay well under real time (< 16 ms/frame, RTF < 0.5)
    runner.reset();
    const bench = makeFormantSpeech(3.2);
    const frames = Math.floor(bench.length / FRAME_SAMPLES);
    const t0 = performance.now();
    for (let i = 0; i < frames; i++) {
      await runner.score(bench.subarray(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES));
    }
    const msPerFrame = (performance.now() - t0) / frames;
    assert.ok(msPerFrame < 16, `inference too slow: ${msPerFrame.toFixed(2)} ms per 32 ms frame`);
  } finally {
    runner.dispose();
    await session.release();
  }
});
