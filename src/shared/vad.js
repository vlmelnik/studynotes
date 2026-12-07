'use strict';
// Cuts a stream of microphone frames into phrases at the pauses, so each
// phrase can be turned into text while the speaker goes on. Energy based:
// speech is clearly louder than the noise floor, which is learned from the
// quiet parts only, so that a long sentence does not raise it. No fixed
// loudness, so a quiet microphone works too.

const PAUSE = 1.2; // seconds of quiet that end a phrase (shorter ones are inside a sentence)
const MAX_PHRASE = 25; // seconds; Whisper reads 30 at once
const LEAD_IN = 0.6; // seconds kept from before the first loud sound

const BLOCK = 0.032; // seconds per loudness measurement
const MIN_LEVEL = 0.0006; // quieter than this is never speech
const SILENT = 0.00001; // digital zeros (muted, noise gate) say nothing about the room
const FIRST_FLOOR = 0.001; // assumed until the room is heard: speech from about 0.003 counts
const MAX_FLOOR = 0.02;
const FALL = 0.3, RISE = 0.03; // per block: the floor drops at once and rises over a second
const ROOM_HEARD = 0.3; // seconds of quiet in a row after which the room is known
const STEADY = 1.25; // a sound whose loudness changes less than this is a noise, not a voice
const UNEVEN = 3; // the same for a livelier noise, if not even a short quiet was heard so far

/**
 * phrases({ rate, pause, max, min }) → { push(frame) → { level, speaking, done: [Float32Array] }, flush() → Float32Array|null }
 * pause: seconds of quiet that end a phrase; max: longest phrase; min: shorter sounds are dropped.
 */
function phrases({ rate = 16000, pause = PAUSE, max = MAX_PHRASE, min = 0.2 } = {}) {
  const size = Math.round(rate * BLOCK);
  const leadBlocks = Math.ceil(LEAD_IN / BLOCK);
  const secondBlocks = Math.round(1 / BLOCK);
  let noise = FIRST_FLOOR;
  let calm = 0, roomKnown = false; // quiet blocks in a row
  let rest = new Float32Array(0);
  let lead = []; // blocks before a phrase
  let cur = []; // blocks of the phrase: { samples, level, loud }
  let len = 0, quiet = 0;

  // speech never raises the floor: only quiet blocks between phrases do
  const floor = (level, loud) => {
    if (level <= SILENT) return;
    calm = loud ? 0 : calm + 1;
    if (calm * BLOCK >= ROOM_HEARD) roomKnown = true;
    if (level < noise) noise += (level - noise) * FALL;
    else if (!loud && !cur.length) noise = Math.min(MAX_FLOOR, noise + (level - noise) * RISE);
  };

  // the typical level of the blocks if their loudness stays within `spread`, else 0
  const evenLevel = (blocks, spread) => {
    const l = blocks.map((b) => b.level).filter((x) => x > SILENT).sort((a, b) => a - b);
    const edge = l.length >> 5; // a few stray blocks do not count
    return l.length >= secondBlocks && l[l.length - 1 - edge] < spread * l[edge] ? l[l.length >> 1] : 0;
  };

  // what was taken for a phrase is the sound of the room
  const isRoom = (level) => {
    noise = Math.min(MAX_FLOOR, level);
    cur = []; len = 0; quiet = 0;
  };

  // the first `count` blocks as one phrase; the others begin the next one
  const take = (count = cur.length) => {
    const head = cur.slice(0, count);
    cur = cur.slice(count);
    len = cur.reduce((n, b) => n + b.samples.length, 0);
    quiet = 0;
    const voiced = head.reduce((n, b) => n + (b.loud ? b.samples.length : 0), 0);
    return voiced / rate >= min ? concat(head.map((b) => b.samples)) : null;
  };

  // where to cut a phrase that got too long: the quietest 0.2 s of its last 5 s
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
    // a phrase begins clearly above the noise and goes on a little below that
    const loud = level > Math.max(MIN_LEVEL, noise * (cur.length ? 2 : 3));
    floor(level, loud);
    const b = { samples, level, loud };
    if (!cur.length) {
      if (!loud) {
        lead.push(b);
        if (lead.length > leadBlocks) lead.shift();
        return;
      }
      cur = lead; lead = [];
      len = cur.reduce((n, x) => n + x.samples.length, 0);
    }
    cur.push(b); len += samples.length;
    quiet = loud ? 0 : quiet + samples.length;
    let p = null;
    const full = (len + size) / rate > max;
    if (quiet / rate >= pause) p = take();
    else if (full || !roomKnown) {
      // a loud room nobody heard quiet yet, or a fan switched on later
      const room = evenLevel(cur, STEADY);
      if (room) isRoom(room);
      else if (full) {
        // probably an uneven noise: keep it in case it was a voice, learn its level
        const uneven = roomKnown ? 0 : evenLevel(cur, UNEVEN);
        p = take(uneven ? cur.length : quietest());
        if (uneven) noise = Math.min(MAX_FLOOR, uneven);
      }
    }
    if (p) done.push(p);
  };

  return {
    push(frame) {
      const done = [];
      const all = rest.length ? concat([rest, frame]) : frame.slice();
      let i = 0;
      for (; i + size <= all.length; i += size) block(all.subarray(i, i + size), done);
      rest = all.slice(i);
      return { level: rms(frame), speaking: cur.length > 0, done };
    },
    flush() {
      if (cur.length && rest.length) cur.push({ samples: rest, level: rms(rest), loud: false });
      rest = new Float32Array(0);
      return cur.length ? take() : null;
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

module.exports = { phrases, PAUSE, MAX_PHRASE, LEAD_IN };
