'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { phrases, PAUSE, MAX_PHRASE, LEAD_IN } = require('../../../src/shared/vad');

const R = 16000, F = 4096;

// Synthetic "microphone": background noise plus a voice-like tone that rises
// and falls with the syllables. Levels are RMS; the noise is seeded.
function signal(parts, { noise = 0.0002, seed = 1 } = {}) {
  let s = seed;
  const rnd = () => ((s = (s * 48271) % 2147483647) / 2147483647 - 0.5);
  const out = new Float32Array(parts.reduce((n, [sec]) => n + Math.round(sec * R), 0));
  let o = 0;
  for (const [sec, level = 0, dip] of parts) {
    for (let i = 0, n = Math.round(sec * R); i < n; i++, o++) {
      const wave = Math.abs(Math.sin(Math.PI * 4 * i / R)); // 4 syllables per second
      // with `dip` (the quietest part of a syllable as a share of the loudest;
      // 1 = steady voicing) `level` is the RMS at the loudest; without, deep dips
      const amplitude = dip === undefined ? 2 * (0.1 + 0.9 * wave) : Math.SQRT2 * (dip + (1 - dip) * wave);
      out[o] = level * amplitude * Math.sin(2 * Math.PI * 220 * o / R) + rnd() * noise * Math.sqrt(12);
    }
  }
  return out;
}

// frames as the app's audio processor delivers them
function run(samples, options) {
  const v = phrases({ rate: R, ...options });
  const out = [];
  for (let i = 0; i < samples.length; i += F) out.push(...v.push(samples.slice(i, i + F)).done);
  const last = v.flush();
  if (last) out.push(last);
  return out;
}

const seconds = (p) => p.length / R;
const rms = (a) => Math.sqrt(a.reduce((e, v) => e + v * v, 0) / a.length);

test('vad: quiet speech over background noise is kept', () => {
  const out = run(signal([[1], [3, 0.003], [2]], { noise: 0.0004 }));
  assert.strictEqual(out.length, 1);
  assert.ok(seconds(out[0]) >= 3, String(seconds(out[0])));
});

test('vad: very quiet speech on a quiet microphone is kept', () => {
  const out = run(signal([[1], [3, 0.0012], [2]], { noise: 0.0001 }));
  assert.strictEqual(out.length, 1);
  assert.ok(seconds(out[0]) >= 3, String(seconds(out[0])));
});

test('vad: speaking right from the start is kept, also when quiet', () => {
  const out = run(signal([[3, 0.004], [2]], { noise: 0.0004 }));
  assert.strictEqual(out.length, 1);
  assert.ok(seconds(out[0]) >= 3, String(seconds(out[0])));
});

test('vad: silence or noise alone gives no phrase', () => {
  assert.strictEqual(run(signal([[10]], { noise: 0 })).length, 0);
  for (const noise of [0.0003, 0.004, 0.03]) assert.strictEqual(run(signal([[20]], { noise })).length, 0, `noise ${noise}`);
});

test('vad: a click is dropped', () => {
  assert.strictEqual(run(signal([[2], [0.05, 0.3], [3]])).length, 0);
});

test('vad: a 0.9 s pause inside a sentence does not cut, a 1.5 s pause does', () => {
  assert.strictEqual(PAUSE, 1.2);
  assert.strictEqual(run(signal([[1], [2, 0.05], [0.9], [2, 0.05], [2]])).length, 1);
  assert.strictEqual(run(signal([[1], [2, 0.05], [1.5], [2, 0.05], [2]])).length, 2);
});

test('vad: the lead-in keeps the onset', () => {
  assert.ok(LEAD_IN >= 0.5);
  // a soft first sound, below the threshold, before the word gets loud
  const samples = signal([[2], [0.3, 0.0004], [2, 0.05], [2]], { noise: 0.0001 });
  const [p] = run(samples);
  const onset = 2 * R;
  const start = samples.findIndex((v, i) => v === p[0] && samples[i + 1] === p[1] && samples[i + 2] === p[2]);
  assert.ok(start >= 0 && start <= onset, `phrase starts at ${start / R} s, speech at ${onset / R} s`);
  assert.ok(rms(p.subarray(0, R / 4)) < 0.01, 'starts before the loud part');
});

test('vad: long talk is cut at 25 s, in the quietest place, and nothing is lost', () => {
  assert.strictEqual(MAX_PHRASE, 25);
  // a short breath at 22 s, too short to end the phrase
  const samples = signal([[22, 0.05], [0.3], [30, 0.05]]);
  const out = run(samples);
  assert.strictEqual(out.length, 3);
  for (const p of out) assert.ok(seconds(p) <= MAX_PHRASE + 0.05, String(seconds(p)));
  assert.ok(Math.abs(seconds(out[0]) - 22.15) < 0.4, `cut at the breath: ${seconds(out[0])}`);
  assert.strictEqual(out.reduce((n, p) => n + p.length, 0), samples.length);
});

test('vad: a talk that is still going comes out on flush', () => {
  const v = phrases({ rate: R });
  const samples = signal([[1.28, 0.05]]);
  for (let i = 0; i < samples.length; i += F) v.push(samples.slice(i, i + F));
  const p = v.flush();
  assert.ok(p && p.length === samples.length, String(p && p.length));
  assert.strictEqual(v.flush(), null);
});

const total = (out) => out.reduce((n, p) => n + seconds(p), 0);
const lengths = (out) => out.map((p) => seconds(p).toFixed(2)).join(' + ') || 'nothing';

test('vad: 15 to 20 s of continuous speech stays whole, also with shallow dips or steady voicing', () => {
  for (const sec of [15, 20]) {
    for (const level of [0.005, 0.012, 0.035]) {
      for (const dip of [0.5, 0.7, 1]) {
        const out = run(signal([[1], [sec, level, dip], [2]], { noise: 0.0004 }));
        assert.ok(out.length === 1 && seconds(out[0]) >= sec, `${sec} s at ${level}, dip ${dip}: ${lengths(out)}`);
      }
    }
  }
});

test('vad: continuous speech is cut only at a real pause', () => {
  const out = run(signal([[1], [18, 0.02, 0.6], [1.5], [8, 0.02, 0.6], [2]]));
  assert.strictEqual(out.length, 2, lengths(out));
  assert.ok(seconds(out[0]) >= 18 && seconds(out[1]) >= 8, lengths(out));
});

test('vad: speech longer than the cap is cut there and goes on being kept', () => {
  const out = run(signal([[1], [60, 0.02, 0.7], [2]]));
  for (const p of out) assert.ok(seconds(p) <= MAX_PHRASE + 0.05, lengths(out));
  assert.ok(total(out) >= 60, lengths(out));
});

test('vad: speech from the very first moment is kept, before any noise floor is known', () => {
  for (const level of [0.004, 0.012, 0.05]) {
    const out = run(signal([[10, level, 0.5], [2]], { noise: 0.0002 }));
    assert.ok(out.length === 1 && seconds(out[0]) >= 10, `level ${level}: ${lengths(out)}`);
  }
});

test('vad: speech after digital silence (noise gate, DTX) is kept', () => {
  for (const silence of [1, 8]) {
    for (const level of [0.004, 0.012, 0.05]) {
      const samples = signal([[silence], [6, level, 0.5], [2]], { noise: 0 });
      const out = run(samples);
      assert.ok(out.length === 1 && total(out) >= 6, `${silence} s of zeros, level ${level}: ${lengths(out)}`);
    }
  }
});

test('vad: a steady noise that starts later is not taken for speech', () => {
  const join = (...a) => Float32Array.from(a.flatMap((x) => Array.from(x)));
  for (const noise of [0.004, 0.03]) {
    const loud = signal([[60]], { noise });
    assert.strictEqual(run(join(signal([[3]], { noise: 0 }), loud)).length, 0, `${noise} after zeros`);
    assert.strictEqual(run(join(signal([[3]], { noise: 0.0002 }), loud)).length, 0, `${noise} after a quiet room`);
  }
});

test('vad: an uneven noise from the start is learned after one capped phrase at most', () => {
  for (const level of [0.0025, 0.008]) {
    let s = 7;
    const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
    const room = signal([[90]], { noise: level });
    // the loudness of every 32 ms changes by up to 40 percent
    for (let i = 0; i < room.length; i += 512) {
      const gain = 0.6 + 0.8 * rnd();
      for (let k = i; k < i + 512 && k < room.length; k++) room[k] *= gain;
    }
    const samples = Float32Array.from([...room, ...signal([[3, 0.06, 0.5], [2]], { noise: level })]);
    const out = run(samples);
    assert.ok(out.length >= 1 && out.length <= 2, `${level}: ${lengths(out)}`);
    assert.ok(seconds(out.at(-1)) >= 3 && seconds(out.at(-1)) < 6, `${level}: ${lengths(out)}`);
  }
});
