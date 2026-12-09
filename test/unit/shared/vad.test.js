'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { phrases, PAUSE, MAX_PHRASE } = require('../../../src/shared/vad');

const R = 16000, F = 4096, B = 512; // 256 ms ScriptProcessor frame, 32 ms block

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

function join(...parts) {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// Speech scaled so the voiced segment's overall RMS equals `targetRms`
function speechRms(sec, targetRms, dip, noise = 0.0004) {
  const unit = signal([[sec, 1, dip]], { noise: 0 });
  const scale = targetRms / rms(unit);
  return signal([[sec, scale, dip]], { noise });
}

// Continuous speech with brief inter-word gaps (< PAUSE) so it stays one run
function continuousWithGaps(totalSec, level, dip, { noise = 0, wordSec = 1.75, gapSec = 0.25 } = {}) {
  const chunks = [];
  let t = 0;
  while (t < totalSec) {
    const w = Math.min(wordSec, totalSec - t);
    chunks.push(signal([[w, level, dip]], { noise }));
    t += w;
    if (t < totalSec) {
      const g = Math.min(gapSec, totalSec - t);
      chunks.push(signal([[g]], { noise }));
      t += g;
    }
  }
  return join(...chunks);
}

// Hard-clipped loud speech (gain 1.5–2.5 clamped to [-1, 1])
function clippedSpeech(sec, gain, dip = 0.5, noise = 0) {
  const s = signal([[sec, 0.8, dip]], { noise });
  for (let i = 0; i < s.length; i++) s[i] = Math.max(-1, Math.min(1, s[i] * gain));
  return s;
}

// Fan with slow sinusoidal amplitude drift (+/- varFrac)
function varyingFan(sec, level, varFrac = 0.25, seed = 7) {
  const s = signal([[sec]], { noise: level, seed });
  for (let i = 0; i < s.length; i++) s[i] *= 1 + varFrac * Math.sin(2 * Math.PI * 0.1 * i / R);
  return s;
}

// Push samples in frames (default 4096 like ScriptProcessor; pass B for 32 ms blocks)
// heard(phrase) plays the recogniser: false = no words, so the cutter learns the room's level.
function run(samples, options, frameSize = F, heard = () => true) {
  const v = phrases({ rate: R, ...options });
  const out = [];
  for (let i = 0; i < samples.length; i += frameSize) {
    for (const p of v.push(samples.slice(i, i + frameSize)).done) { out.push(p); if (!heard(p)) v.notSpeech(p); }
  }
  const last = v.flush();
  if (last) out.push(last);
  return out;
}

const seconds = (p) => p.length / R;
const total = (out) => out.reduce((n, p) => n + seconds(p), 0);
const lengths = (out) => out.map((p) => seconds(p).toFixed(2)).join(' + ') || 'nothing';
const rms = (a) => Math.sqrt(a.reduce((e, v) => e + v * v, 0) / Math.max(1, a.length));

// 1. Quiet speech RMS 0.004-0.005 after a quiet room
test('vad: 1. quiet speech RMS 0.004-0.005 after a quiet room is kept', () => {
  for (const targetRms of [0.004, 0.005]) {
    for (const dip of [0.35, 0.6, 1]) {
      const samples = join(signal([[2]], { noise: 0.0004 }), speechRms(4, targetRms, dip, 0.0004), signal([[2]], { noise: 0.0004 }));
      const out = run(samples, {}, B);
      assert.ok(out.length === 1 && seconds(out[0]) >= 4, `rms ${targetRms}, dip ${dip}: ${lengths(out)}`);
    }
  }
});

// 2. Speech from t=0 and after 1-3 s of digital zeros
test('vad: 2. speech from t=0 and after 1-3 s of digital zeros is kept', () => {
  for (const level of [0.004, 0.012, 0.05]) {
    const atStart = run(signal([[5, level, 0.35], [2]], { noise: 0.0002 }), {}, B);
    assert.ok(atStart.length === 1 && seconds(atStart[0]) >= 5, `t=0 level ${level}: ${lengths(atStart)}`);
    for (const zeros of [1, 2, 3]) {
      const afterZeros = run(signal([[zeros], [5, level, 0.35], [2]], { noise: 0 }), {}, B);
      assert.ok(afterZeros.length === 1 && seconds(afterZeros[0]) >= 5, `${zeros} s zeros, level ${level}: ${lengths(afterZeros)}`);
    }
  }
});

// 3. 15-20 s continuous speech; real pauses >=1.2 s split, 0.8-1.15 s do not
test('vad: 3. 15-20 s continuous speech stays one phrase; pauses >=1.2 s split, 0.8-1.15 s do not', () => {
  assert.strictEqual(PAUSE, 1.2);
  for (const sec of [15, 20]) {
    for (const level of [0.005, 0.012, 0.035]) {
      for (const dip of [0.35, 0.7, 1]) {
        const out = run(signal([[1], [sec, level, dip], [2]], { noise: 0.0004 }), {}, B);
        assert.ok(out.length === 1 && seconds(out[0]) >= sec, `${sec} s at ${level}, dip ${dip}: ${lengths(out)}`);
      }
    }
  }
  for (const gap of [0.8, 1.0, 1.15]) {
    const out = run(signal([[1], [3, 0.05, 0.35], [gap], [3, 0.05, 0.35], [2]]), {}, B);
    assert.strictEqual(out.length, 1, `pause ${gap} s should not split: ${lengths(out)}`);
  }
  for (const gap of [1.25, 1.5]) {
    const out = run(signal([[1], [3, 0.05, 0.35], [gap], [3, 0.05, 0.35], [2]]), {}, B);
    assert.strictEqual(out.length, 2, `pause ${gap} s should split: ${lengths(out)}`);
  }
});

// 4. 40 s continuous speech (dip 0.35-1.0, from t=0 and after zeros) + following sentence after 2 s zeros
test('vad: 4. 40 s continuous speech emits all audio and keeps a following sentence after 2 s zeros', () => {
  assert.strictEqual(MAX_PHRASE, 25);
  for (const leadZeros of [0, 2]) {
    for (const dip of [0.35, 0.7, 1]) {
      const head = leadZeros ? signal([[leadZeros]], { noise: 0 }) : new Float32Array(0);
      const longTalk = continuousWithGaps(40, 0.02, dip, { noise: 0 });
      const samples = join(head, longTalk, signal([[2]], { noise: 0 }), signal([[3, 0.02, 0.35], [2]], { noise: 0 }));
      const out = run(samples, {}, B);
      assert.strictEqual(out.length, 3, `zeros=${leadZeros} dip=${dip}: ${lengths(out)}`);
      for (const p of out) assert.ok(seconds(p) <= MAX_PHRASE + 0.05, `cap exceeded: ${lengths(out)}`);
      assert.ok(seconds(out[0]) + seconds(out[1]) >= 40, `40 s cut short: ${lengths(out)}`);
      assert.ok(seconds(out[2]) >= 3, `following sentence dropped: ${lengths(out)}`);
    }
  }
});

// 5a. Sustained vowel 1.5 s then normal speech
test('vad: 5a. sustained vowel 1.5 s then normal speech is kept', () => {
  for (const leadZeros of [0, 2]) {
    const head = leadZeros ? signal([[leadZeros]], { noise: 0 }) : new Float32Array(0);
    const out = run(join(head, signal([[1.5, 0.02, 1], [3, 0.02, 0.35], [2]], { noise: 0 })), {}, B);
    assert.ok(out.length === 1 && seconds(out[0]) >= 4.5, `vowel zeros=${leadZeros}: ${lengths(out)}`);
  }
});

// 5b. Monotone dip 0.8-1.0 for 10 s and 30 s
test('vad: 5b. monotone dip 0.8-1.0 for 10 s and 30 s is kept', () => {
  for (const dip of [0.8, 1]) {
    for (const level of [0.005, 0.02, 0.08]) {
      const out = run(signal([[10, level, dip], [2]], { noise: 0 }), {}, B);
      assert.ok(out.length === 1 && seconds(out[0]) >= 10, `monotone 10 s dip=${dip} lvl=${level}: ${lengths(out)}`);
    }
    const loud30 = run(signal([[30, 0.08, dip], [2]], { noise: 0 }), {}, B);
    assert.ok(loud30.length === 2 && total(loud30) >= 30, `monotone 30 s loud dip=${dip}: ${lengths(loud30)}`);
    const gapped30 = run(join(continuousWithGaps(30, 0.02, dip, { noise: 0 }), signal([[2]], { noise: 0 })), {}, B);
    assert.ok(gapped30.length === 2 && total(gapped30) >= 30, `monotone 30 s gapped dip=${dip}: ${lengths(gapped30)}`);
  }
});

// 5c. Hard-clipped loud speech (gain 1.5-2.5 clamped to +-1)
test('vad: 5c. hard-clipped loud speech (gain 1.5-2.5) is kept', () => {
  for (const gain of [1.5, 2.0, 2.5]) {
    const c10 = run(join(clippedSpeech(10, gain), signal([[2]], { noise: 0 })), {}, B);
    assert.ok(c10.length === 1 && seconds(c10[0]) >= 10, `clipped 10 s gain=${gain}: ${lengths(c10)}`);
    const c30 = run(join(clippedSpeech(30, gain), signal([[2]], { noise: 0 })), {}, B);
    assert.ok(c30.length === 2 && total(c30) >= 30, `clipped 30 s gain=${gain}: ${lengths(c30)}`);
  }
});

// 6. Soft non-triggering sounds (0.002-0.025) separated by digital zeros, then speech at 0.04
test('vad: 6. soft non-triggering sounds separated by digital zeros never lock the floor above 0.04 speech', () => {
  const parts = [];
  for (const lvl of [0.002, 0.004, 0.008, 0.014, 0.022, 0.025]) {
    parts.push(signal([[2, lvl, 1], [2]], { noise: 0 }));
  }
  parts.push(signal([[3, 0.04, 0.35], [2]], { noise: 0 }));
  const out = run(join(...parts), {}, B);
  assert.ok(out.length >= 1 && seconds(out.at(-1)) >= 3, `last speech dropped: ${lengths(out)}`);
});

// 7a. Silence and quiet room produce 0 phrases; constant fan from start/after zeros stops after learning cut
test('vad: 7a. silence and quiet room give 0 phrases; constant fan (0.004, 0.03) stops after at most 1-2 cuts', () => {
  assert.strictEqual(run(signal([[10]], { noise: 0 }), {}, B).length, 0);
  for (const noise of [0.0003, 0.002]) {
    assert.strictEqual(run(signal([[20]], { noise }), {}, B).length, 0, `quiet room ${noise}`);
  }
  for (const noise of [0.004, 0.03]) {
    const fromStart = run(signal([[90]], { noise }), {}, B, () => false);
    assert.ok(fromStart.length <= 2, `const fan ${noise} from start: ${lengths(fromStart)}`);
    const afterZeros = run(join(signal([[3]], { noise: 0 }), signal([[90]], { noise })), {}, B, () => false);
    assert.ok(afterZeros.length <= 2, `const fan ${noise} after zeros: ${lengths(afterZeros)}`);
  }
});

// 7b. Mid-session fan (constant or +/-15-30% slow variation) stops after 1-2 cuts and keeps 0.03 speech afterwards
test('vad: 7b. mid-session constant or slow-varying fan stops after 1-2 cuts and keeps 0.03 speech afterwards', () => {
  for (const noise of [0.004, 0.03]) {
    const steadyMid = run(join(signal([[3]], { noise: 0.0002 }), signal([[90]], { noise })), {}, B, () => false);
    assert.ok(steadyMid.length <= 2, `mid steady fan ${noise}: ${lengths(steadyMid)}`);
    for (const varFrac of [0.15, 0.3]) {
      const slowMid = run(join(signal([[3]], { noise: 0.0002 }), varyingFan(90, noise, varFrac)), {}, B, () => false);
      assert.ok(slowMid.length <= 2, `mid varying fan ${noise} +- ${varFrac * 100}%: ${lengths(slowMid)}`);
    }
  }
  for (const fan of [signal([[90]], { noise: 0.004 }), varyingFan(90, 0.004, 0.25)]) {
    const samples = join(signal([[3]], { noise: 0.0002 }), fan, signal([[3, 0.03, 0.35], [2]], { noise: 0.004 }));
    const out = run(samples, {}, B, (p) => rms(p) > 0.01);
    assert.ok(out.length >= 1 && out.length <= 3, `fan + speech: ${lengths(out)}`);
    assert.ok(seconds(out.at(-1)) >= 3 && seconds(out.at(-1)) < 6, `speech after fan: ${lengths(out)}`);
  }
});

// 8a. Loud click 0.15 s then quiet speech
test('vad: 8a. loud click 0.15 s is dropped and following quiet speech is kept', () => {
  assert.strictEqual(run(signal([[2], [0.05, 0.3], [3]]), {}, B).length, 0);
  const samples = join(signal([[1], [0.15, 0.3, 1], [2]], { noise: 0.0002 }), speechRms(3, 0.004, 0.35, 0.0002), signal([[2]], { noise: 0.0002 }));
  const out = run(samples, {}, B);
  assert.strictEqual(out.length, 1, lengths(out));
  assert.ok(seconds(out[0]) >= 3 && seconds(out[0]) < 6, lengths(out));
});

// 8b. 1 hour of alternating speech/silence keeps memory bounded
test('vad: 8b. 1 hour of alternating speech and silence keeps memory bounded', () => {
  const v = phrases({ rate: R });
  const speech = signal([[4, 0.03, 0.35]], { noise: 0.0002 });
  const silence = signal([[2]], { noise: 0.0002 });
  const cycle = join(speech, silence); // 6 s per cycle, 600 cycles = 3600 s (1 h)
  let count = 0;
  let maxLen = 0;
  const feed = (buf) => {
    for (let i = 0; i < buf.length; i += F) {
      const r = v.push(buf.subarray(i, i + F));
      for (const p of r.done) {
        count++;
        if (p.length > maxLen) maxLen = p.length;
      }
    }
  };
  for (let c = 0; c < 20; c++) feed(cycle);
  const heapBefore = process.memoryUsage().heapUsed;
  for (let c = 20; c < 600; c++) feed(cycle);
  const last = v.flush();
  if (last) count++;
  const heapAfter = process.memoryUsage().heapUsed;
  assert.strictEqual(count, 600, `expected 600 phrases, got ${count}`);
  assert.ok(maxLen / R <= MAX_PHRASE + 0.05, `max phrase ${maxLen / R} s`);
  assert.ok(heapAfter - heapBefore < 50 * 1024 * 1024, `heap grew by ${((heapAfter - heapBefore) / 1048576).toFixed(1)} MB`);
});

// Existing scenario tests: pre-roll, quietest breath cut, flush & public API
test('vad: long talk cuts at the quietest breath with zero sample loss, and flush returns in-progress phrase', () => {
  const breath = signal([[22, 0.05], [0.3], [30, 0.05]]);
  const out1 = run(breath);
  assert.strictEqual(out1.length, 3, lengths(out1));
  for (const p of out1) assert.ok(seconds(p) <= MAX_PHRASE + 0.05, lengths(out1));
  assert.ok(Math.abs(seconds(out1[0]) - 22.15) < 0.4, `cut at breath: ${seconds(out1[0])}`);
  assert.strictEqual(out1.reduce((n, p) => n + p.length, 0), breath.length);

  // one block of pre-roll before first loud block
  const v0 = phrases({ rate: R });
  const all = join(signal([[1]], { noise: 0.0001 }), signal([[2, 0.05, 1]], { noise: 0.0001 }), signal([[2]], { noise: 0.0001 }));
  const out0 = [];
  for (let i = 0; i < all.length; i += B) out0.push(...v0.push(all.subarray(i, i + B)).done);
  assert.strictEqual(out0.length, 1);
  assert.ok(rms(out0[0].subarray(0, B)) < 0.001, 'starts with quiet pre-roll');

  // in-progress phrase comes out on flush, then null
  const v = phrases({ rate: R });
  const short = signal([[1.28, 0.05]]);
  let lastState = null;
  for (let i = 0; i < short.length; i += F) lastState = v.push(short.slice(i, i + F));
  assert.strictEqual(lastState.speaking, true);
  assert.ok(lastState.level > 0.01);
  const p = v.flush();
  assert.ok(p && p.length === short.length, String(p && p.length));
  assert.strictEqual(v.flush(), null);
});

// Fluent speech without any gap for longer than the cap: the cut must not teach the floor
// the speech's own level (its quietest blocks are still far above the room).
test('vad: 60 s of speech without gaps over room noise is emitted in full', () => {
  for (const level of [0.02, 0.05]) {
    for (const dip of [0.35, 0.6, 0.8]) {
      const samples = signal([[1], [60, level, dip], [2]], { noise: 0.0003 });
      const out = run(samples, {}, B);
      assert.ok(total(out) >= 60, `level ${level} dip ${dip}: ${lengths(out)}`);
    }
  }
});

// A soft consonant before the vowel belongs to the word.
test('vad: soft word onsets up to 0.25 s are kept in the phrase', () => {
  for (const onset of [0.15, 0.25]) {
    const samples = signal([[2], [onset, 0.0025, 1], [2, 0.05, 0.35], [2]], { noise: 0.0002 });
    const out = run(samples, {}, B);
    assert.strictEqual(out.length, 1, lengths(out));
    // the phrase reaches back to the onset: onset + vowel + the 1.2 s pause tail
    assert.ok(seconds(out[0]) >= onset + 2 + PAUSE - 0.04, `onset ${onset}: ${lengths(out)}`);
  }
});

// Loudness alone cannot tell a hum or coloured fan noise from smooth fluent speech, so the
// cutter never learns the floor by itself: only from phrases the recogniser found empty.
test('vad: hum and coloured fan noise are learned from empty phrases; smooth speech is never dropped', () => {
  const hum = (sec, level) => {
    const s = signal([[sec]], { noise: level * 0.5, seed: 3 });
    for (let i = 0; i < s.length; i++) s[i] += level * 0.85 * (Math.sin(2 * Math.PI * 50 * i / R) + Math.sin(2 * Math.PI * 100 * i / R));
    return s;
  };
  const pink = (sec, level) => {
    const w = signal([[sec]], { noise: 1, seed: 5 });
    let y = 0;
    for (let i = 0; i < w.length; i++) { y = 0.98 * y + 0.02 * w[i]; w[i] = y; }
    const k = level / rms(w);
    for (let i = 0; i < w.length; i++) w[i] *= k;
    return w;
  };
  for (const make of [hum, pink]) {
    for (const level of [0.004, 0.03]) {
      const out = run(join(signal([[3]], { noise: 0.0002 }), make(90, level)), {}, B, () => false);
      assert.ok(out.length <= 2, `${make.name} ${level}: ${lengths(out)}`);
    }
  }
  // fluent speech whose loudness is smoothed like a reverberant room: everything is emitted
  for (const tau of [0.3, 0.8]) {
    const sp = signal([[50, 0.02, 0.35]], { noise: 0 });
    let env = 0;
    const a = Math.exp(-1 / (tau * R));
    for (let i = 0; i < sp.length; i++) { env = Math.max(Math.abs(sp[i]), a * env); sp[i] = sp[i] * 0.3 + env * 0.7 * Math.sin(2 * Math.PI * 220 * i / R); }
    const out = run(join(signal([[1]], { noise: 0.0003 }), sp, signal([[2]], { noise: 0.0003 })), {}, B);
    assert.ok(total(out) >= 50, `tau ${tau}: ${lengths(out)}`);
  }
});

test('vad: the phrase being spoken can be read, with its pre-roll, before it ends', () => {
  const cut = phrases({ rate: R });
  const done = [];
  const feed = (a) => { for (let i = 0; i < a.length; i += F) done.push(...cut.push(a.subarray(i, i + F)).done); };
  feed(signal([[1, 0]]));
  assert.strictEqual(cut.partial(), null);
  feed(speechRms(1.5, 0.05, 0.5));
  const first = cut.partial();
  assert.ok(first.length / R > 1.5 && first.length / R < 2, 'speech and ~0.25 s before it');
  assert.strictEqual(first.samples().length, first.length);
  feed(speechRms(1, 0.05, 0.5));
  const later = cut.partial();
  assert.strictEqual(later.key, first.key, 'the same phrase');
  assert.ok(later.length > first.length);
  feed(signal([[0.5, 0]]));
  assert.ok(cut.partial().quiet / R > 0.2, 'the quiet at its end is counted');
  feed(signal([[1.5, 0]]));
  assert.strictEqual(done.length, 1);
  assert.strictEqual(cut.partial(), null);
  feed(speechRms(1.5, 0.05, 0.5));
  assert.notStrictEqual(cut.partial().key, first.key, 'a new phrase');
});
