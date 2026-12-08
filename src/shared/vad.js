'use strict';
// Cuts a stream of microphone frames into phrases at the pauses, so each
// phrase can be turned into text while the speaker goes on. Energy based:
// the noise floor follows the quiet parts, speech is clearly louder.

const PAUSE = 1.2; // seconds of quiet that end a phrase (shorter ones are inside a sentence)
const MAX_PHRASE = 25; // seconds; Whisper reads 30 at once
const BLOCK = 0.032; // seconds per loudness measurement
const MIN_LEVEL = 0.003; // quieter than this is never speech
const FIRST_FLOOR = 0.001; // initial noise floor
const MAX_FLOOR = 0.02; // upper bound for the noise floor
const PRE_ROLL = 8; // blocks (~0.25 s) kept before a phrase, so soft word onsets are not cut

/**
 * phrases({ rate, pause, max, min }) → { push(frame) → { level, speaking, done: [Float32Array] }, notSpeech(phrase), partial() → { key, length, quiet, samples() }|null, flush() → Float32Array|null }
 * pause: seconds of quiet that end a phrase; max: longest phrase; min: shorter sounds are dropped.
 */
function phrases({ rate = 16000, pause = PAUSE, max = MAX_PHRASE, min = 0.2 } = {}) {
  const size = Math.round(rate * BLOCK);
  let noise = FIRST_FLOOR;
  let rest = new Float32Array(0);
  let pre = []; // quiet blocks just before a phrase starts (soft onsets)
  let cur = []; // blocks of the current phrase: { samples, level, loud }
  let len = 0, quiet = 0;

  // the first `count` blocks as one phrase; the rest begin the next one
  const take = (count = cur.length) => {
    const head = cur.slice(0, count);
    cur = cur.slice(count);
    len = cur.reduce((n, b) => n + b.samples.length, 0);
    quiet = 0;
    const voiced = head.reduce((n, b) => n + (b.loud ? b.samples.length : 0), 0);
    return { head, phrase: voiced / rate >= min ? concat(head.map((b) => b.samples)) : null };
  };

  // where to cut a phrase that hit `max`: the quietest 0.2 s window in its last 5 s
  const quietest = () => {
    const w = Math.ceil(0.2 / BLOCK);
    let best = cur.length, low = Infinity;
    for (let i = Math.max(1, cur.length - Math.ceil(5 / BLOCK)); i + w <= cur.length; i++) {
      let e = 0;
      for (let k = i; k < i + w; k++) e += cur[k].level;
      if (e < low) { low = e; best = i + (w >> 1); }
    }
    return best;
  };

  const block = (samples, done) => {
    const level = rms(samples);
    const loud = level > Math.max(MIN_LEVEL, noise * 3);
    // Digital zeros (level 0) are ordinary non-loud blocks, so the floor decays during them.
    // While speaking, non-loud syllable dips may lower the floor but never raise it.
    if (!loud && (!cur.length || level < noise)) {
      noise = Math.min(MAX_FLOOR, noise * 0.95 + level * 0.05);
    }
    const b = { samples, level, loud };
    const used = cur.length > 0 || loud; // b becomes part of a phrase
    if (cur.length) {
      cur.push(b); len += samples.length;
      quiet = loud ? 0 : quiet + samples.length;
      if (quiet / rate >= pause) {
        const { phrase } = take();
        if (phrase) done.push(phrase);
      } else if ((len + size) / rate > max) {
        const { phrase } = take(quietest());
        if (phrase) done.push(phrase);
      }
    } else if (loud) {
      for (const p of pre) { cur.push(p); len += p.samples.length; }
      cur.push(b); len += samples.length;
    }
    // pre-roll: only quiet blocks that no phrase has taken yet
    if (used) pre = [];
    else { pre.push(b); if (pre.length > PRE_ROLL) pre.shift(); }
  };

  return {
    push(frame) {
      const done = [];
      const all = rest.length ? concat([rest, frame]) : frame;
      let i = 0;
      for (; i + size <= all.length; i += size) block(all.slice(i, i + size), done);
      rest = all.slice(i);
      return { level: rms(frame), speaking: cur.length > 0, done };
    },
    // The recogniser found no words in this phrase: it was the room (a fan, a hum).
    // Its quiet level becomes the floor, so the same sound does not start phrases again.
    // (Loudness alone cannot tell a fan from fluent speech; the recogniser can.)
    notSpeech(samples) {
      const levels = [];
      for (let i = 0; i + size <= samples.length; i += size) levels.push(rms(samples.subarray(i, i + size)));
      if (!levels.length) return;
      levels.sort((a, b) => a - b);
      noise = Math.max(noise, Math.min(MAX_FLOOR, levels[Math.floor(levels.length * 0.1)]));
    },
    // The phrase being spoken (with its pre-roll), or null – for the text shown
    // while speaking. samples() joins the audio only when it is asked for.
    partial() {
      const blocks = cur;
      return blocks.length ? { key: blocks[0], length: len, quiet, samples: () => concat(blocks.map((b) => b.samples)) } : null;
    },
    flush() {
      if (cur.length && rest.length) cur.push({ samples: rest, level: rms(rest), loud: false });
      rest = new Float32Array(0);
      return cur.length ? take().phrase : null;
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

module.exports = { phrases, PAUSE, MAX_PHRASE };
