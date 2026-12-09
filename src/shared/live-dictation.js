'use strict';
// Text while speaking: the phrase still being spoken is recognised again and
// again on its growing audio and shown as provisional words, until the pause
// ends it and the final pass over the whole phrase replaces them. This module
// only decides when to run such a pass and what to show.

const { isNoise } = require('./speech-models');

const PASS_EVERY = 800; // ms, at least, between the starts of two passes
const MAX_PASS = 2500; // ms; a slower pass is the last one of its phrase
const SLACK = 300; // ms; the audio arrives in blocks of about this length
const FIRST_AUDIO = 0.8; // seconds of speech before the first pass
const SURE_LANGUAGE = 3; // seconds of audio before the detected language is kept

/** How dictated words are added after `before`. */
const joinSpoken = (before, text) => (before && !/\s$/.test(before) ? ' ' : '') + text;

/**
 * livePasses({ recognise, show }) → { next(part), phraseEnd() → settle(), cancel() }
 * recognise(samples, language|null) → { text, language, stale? }
 * show(text): the provisional words; '' removes them.
 * next(part): the cutter's partial() after each frame of audio.
 * phraseEnd(): the cutter emitted the phrase. Call what it returns when its
 * final words are in (or it had none); until then no pass is started.
 */
function livePasses({ recognise, show, now = () => Date.now(), rate = 16000 }) {
  let phrase = null; // key of the phrase being spoken
  let heard = 0; // its samples in the last pass
  let language = null;
  let slow = false; // no more passes for this phrase
  let epoch = 0; // results of an earlier phrase are stale
  let running = false;
  let started = -Infinity;
  let rested = -Infinity; // after a pass, Whisper rests half as long as it took
  let finals = 0; // phrases waiting for their final pass
  let shown = false;
  let cancelled = false;

  const reset = (key) => { phrase = key; heard = 0; language = null; slow = false; epoch++; };
  const clear = () => { if (shown) { shown = false; show(''); } };

  return {
    next(part) {
      if (cancelled) return;
      const key = part ? part.key : null;
      if (key !== phrase) {
        reset(key);
        if (!finals) clear(); // the cutter dropped a sound too short for a phrase
      }
      if (!part || slow || running || finals || now() - started < PASS_EVERY || now() < rested) return;
      const spoken = part.length - part.quiet; // up to the last sound
      if (spoken < FIRST_AUDIO * rate || spoken <= heard) return;

      const mine = epoch;
      const samples = part.samples();
      // what was gained since the pass before (the first one has none to compare with)
      const gained = heard ? ((samples.length - heard) / rate) * 1000 : Infinity;
      heard = samples.length;
      started = now();
      running = true;
      new Promise((resolve) => resolve(recognise(samples, language))).then((r) => {
        if (mine !== epoch || !r || r.stale) return; // dropped for a final pass: no rest needed
        rested = now() + (now() - started) / 2;
        // slower than real time: leave this phrase to the final pass
        if (now() - started > Math.min(MAX_PASS, gained + SLACK)) slow = true;
        if (samples.length >= SURE_LANGUAGE * rate && r.language) language = r.language;
        const text = String(r.text || '').trim();
        if (isNoise(text)) clear();
        else { shown = true; show(text); }
      }).catch(() => {
        if (mine === epoch) slow = true; // the final pass reports what is wrong
      }).finally(() => { running = false; });
    },
    phraseEnd() {
      reset(null);
      finals++;
      let done = false;
      return () => {
        if (done || cancelled) return;
        done = true;
        finals--;
        clear();
      };
    },
    cancel() {
      cancelled = true;
      epoch++;
      clear();
    },
  };
}

module.exports = { livePasses, joinSpoken, PASS_EVERY, MAX_PASS };
