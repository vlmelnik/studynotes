'use strict';
// The audio of one recording on its way to the speech model: Silero scores per
// 32 ms frame decide what is speech (with some audio before and after it), and
// for models that hear a limited stretch at once the recording is cut at the
// pauses. Ported from T3 Code (apps/server/src/speech/audio.ts, MIT,
// Copyright (c) 2026 T3 Tools Inc.).

const RATE = 16000;

/**
 * frameSamples: samples per score (512); filterSilence: drop what is not speech;
 * nativeStreaming: the model streams (no cutting, longer tail); longForm: the
 * model takes long audio itself; maxAudioMs: what it hears at once (0: no limit).
 */
function createSpeechAudio({ frameSamples: frame, filterSilence, nativeStreaming, longForm, maxAudioMs }) {
  const rate = RATE;
  const prefill = Math.ceil((450 * rate) / 1000 / frame);
  const onset = Math.ceil((60 * rate) / 1000 / frame);
  const tail = Math.ceil(((nativeStreaming ? 1650 : 450) * rate) / 1000 / frame);
  const eligible = !nativeStreaming && !longForm;
  // half the model's window, so the text fits its output limit
  const maximum = Math.min(40 * rate, maxAudioMs > 0 ? Math.max(1, Math.floor((maxAudioMs * rate) / 2000)) : 40 * rate);
  const minimum = Math.min(5 * rate, Math.floor(maximum / 4));
  const target = Math.min(30 * rate, maximum * 0.75);
  const blocks = [];
  const probs = [];
  const keep = [];
  let length = 0;
  let start = 0;
  let streamAt = 0;
  let inSpeech = false;
  let onsetCount = 0;
  let hangover = 0;

  const raw = (from, to) => {
    const out = new Float32Array(to - from);
    for (const b of blocks) {
      const left = Math.max(from, b.start);
      const right = Math.min(to, b.start + b.pcm.length);
      if (left < right) out.set(b.pcm.subarray(left - b.start, right - b.start), left - from);
    }
    return out;
  };
  const read = (from, to) => {
    const pcm = raw(from, to);
    if (!filterSilence) return pcm;
    let count = 0;
    for (let at = from; at < to;) {
      const end = Math.min(to, (Math.floor(at / frame) + 1) * frame);
      if (keep[Math.floor(at / frame)]) {
        pcm.copyWithin(count, at - from, end - from);
        count += end - at;
      }
      at = end;
    }
    return pcm.subarray(0, count);
  };
  // where to cut: the middle of each pause (Silero's own hysteresis, apart
  // from the 0.3 threshold of the filter)
  const pauses = (samples, final) => {
    const segments = [];
    let speechStart, silenceStart;
    for (let i = 0; i < probs.length; i++) {
      const at = i * frame;
      if (probs[i] >= 0.5) {
        silenceStart = undefined;
        speechStart ??= at;
      } else if (probs[i] < 0.35 && speechStart !== undefined) {
        silenceStart ??= at;
        if (at - silenceStart >= 0.1 * rate) {
          if (silenceStart - speechStart > 0.25 * rate) segments.push({ start: speechStart, end: silenceStart });
          speechStart = silenceStart = undefined;
        }
      }
    }
    if (speechStart !== undefined && samples - speechStart > 0.25 * rate) segments.push({ start: speechStart, end: samples });
    const candidates = [];
    let end = 0;
    for (const s of segments) {
      if (s.start > end) candidates.push({ cut: Math.floor((end + s.start) / 2), gap: (s.start - end) / rate });
      end = s.end;
    }
    // the middle of a pause still going on can move: only final audio uses it
    if (final && samples > end) candidates.push({ cut: Math.floor((end + samples) / 2), gap: (samples - end) / rate });
    return candidates;
  };

  return {
    append(pcm) {
      blocks.push({ start: length, pcm });
      length += pcm.length;
    },
    score(firstFrame, scores) {
      if (firstFrame !== probs.length || scores.some((p) => !Number.isFinite(p) || p < 0 || p > 1)) throw new Error('Invalid Silero frame sequence.');
      for (const p of scores) {
        const i = probs.length;
        probs.push(p);
        keep.push(false);
        const voiced = p > 0.3;
        if (!inSpeech && voiced) {
          if (++onsetCount >= onset) {
            inSpeech = true;
            hangover = tail;
            onsetCount = 0;
            for (let j = Math.max(0, i - prefill); j <= i; j++) keep[j] = true;
          }
        } else if (inSpeech && voiced) {
          hangover = tail;
          keep[i] = true;
        } else if (inSpeech && hangover > 0) {
          hangover--;
          keep[i] = true;
        } else {
          inSpeech = false;
          onsetCount = 0;
        }
      }
    },
    audio: () => raw(0, length),
    samples: () => length,
    hasSpeech: () => keep.includes(true),
    /** The audio ready for the model: everything new (streaming) or whole stretches between pauses. */
    take(final = false) {
      const samples = Math.min(length, probs.length * frame);
      // a very short sound stopped before its onset was confirmed is kept
      if (final && onsetCount > 0) for (let i = Math.max(0, probs.length - 1 - prefill); i < probs.length; i++) keep[i] = true;
      if (nativeStreaming) {
        const out = read(streamAt, samples);
        let lastKept = streamAt;
        for (let i = Math.floor(streamAt / frame); i < probs.length; i++) if (!filterSilence || keep[i]) lastKept = Math.min(samples, (i + 1) * frame);
        streamAt = Math.max(lastKept, Math.max(0, samples - prefill * frame));
        return out.length ? [out] : [];
      }
      const chunks = [];
      const lookahead = Math.max(minimum, (prefill + onset) * frame);
      if (eligible && samples - start > maximum + (final ? 0 : lookahead)) {
        const candidates = pauses(samples, final);
        while (samples - start > maximum + (final ? 0 : lookahead)) {
          let best, fallback;
          for (const c of candidates) {
            const position = c.cut - start;
            if (position < minimum || position > maximum) continue;
            const offTarget = (position - target) / rate;
            const score = Math.min(c.gap, 1) - Math.abs(offTarget) * (offTarget > 0 ? 0.1 : 0.05);
            if (!fallback || score > fallback.score) fallback = { cut: c.cut, score };
            if (samples - c.cut >= minimum && (!best || score > best.score)) best = { cut: c.cut, score };
          }
          const hard = start + (samples - start < maximum + minimum ? Math.floor((samples - start) / 2) : maximum);
          const cut = (best ?? fallback)?.cut ?? hard;
          const chunk = read(start, cut);
          if (chunk.length) chunks.push(chunk);
          start = cut;
        }
      }
      if (final && samples > start) {
        const chunk = read(start, samples);
        if (chunk.length) chunks.push(chunk);
        start = samples;
      }
      return chunks;
    },
  };
}

/**
 * An audio file of the chat in pieces of at most `pieceSeconds`, each cut at the
 * quietest 100 ms of its last `searchSeconds` (a pause between words), so a
 * dictation started meanwhile waits for one piece at most. → [[start, end]].
 */
function splitAudio(pcm, { pieceSeconds = 20, searchSeconds = 4 } = {}) {
  const piece = Math.round(pieceSeconds * RATE), search = Math.round(searchSeconds * RATE), win = RATE / 10, hop = win / 4;
  const out = [];
  let start = 0;
  while (pcm.length - start > piece) {
    let cut = start + piece, best = Infinity;
    for (let at = start + piece - win; at >= start + piece - search; at -= hop) {
      let sum = 0;
      for (let i = at; i < at + win; i++) sum += pcm[i] * pcm[i];
      if (sum < best) { best = sum; cut = at + win / 2; }
    }
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, pcm.length]);
  return out;
}

module.exports = { createSpeechAudio, splitAudio, RATE };
