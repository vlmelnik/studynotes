// Page-side client for the Silero VAD worker (src/renderer/vad-worker.js) and
// the dictation cutter wrapper that runs Silero when ready and falls back to
// the energy cutter (src/shared/vad.js) while loading or on any failure.

import vadMod from '../shared/vad.js';
import sileroMod from '../shared/vad-silero.js';

const { phrases: energyPhrases } = vadMod;
const { probPhrases, FRAME_SAMPLES, RATE, rms, concat } = sileroMod;

const IDLE_MS = 3 * 60_000;
const INIT_TIMEOUT_MS = 30_000;
const SCORE_TIMEOUT_MS = 10_000;
const MAX_IN_FLIGHT = 20; // ~5 s backlog cap before falling back to energy

const defaultWorker = () => new Worker(new URL('./vad-worker.js', import.meta.url), { type: 'module' });

/**
 * Manages one lazy browser worker running Silero VAD v5. Starts on first
 * `prepare()`, stays warm across consecutive dictations (resetting RNN state
 * between sessions), and terminates after `idleMs` of inactivity.
 */
export function createVadClient({
  createWorker = defaultWorker,
  idleMs = IDLE_MS,
  initTimeoutMs = INIT_TIMEOUT_MS,
  scoreTimeoutMs = SCORE_TIMEOUT_MS,
} = {}) {
  let worker = null;
  let initialized = false;
  let idle = null;
  let nextId = 0;
  let active = null;
  const queue = [];

  function stop(message = 'Silero VAD worker stopped') {
    clearTimeout(idle);
    idle = null;
    initialized = false;
    const w = worker;
    worker = null;
    if (w) {
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
      w.terminate();
    }
    const err = new Error(message);
    const cur = active;
    active = null;
    const waiting = queue.splice(0);
    if (cur) cur.finish(err);
    for (const item of waiting) item.reject(err);
  }

  function start() {
    const w = createWorker();
    worker = w;
    initialized = false;
    w.onmessage = (event) => {
      if (worker !== w) return;
      const { id, result, error } = (event && event.data) || {};
      if (active && active.id === id) active.finish(error ? new Error(error) : null, result);
    };
    w.onerror = (event) => {
      if (worker !== w) return;
      event?.preventDefault?.();
      stop((event && event.message) || 'Silero VAD worker crashed');
    };
    w.onmessageerror = () => {
      if (worker !== w) return;
      stop('Silero VAD message could not be read');
    };
  }

  function pump() {
    if (active) return;
    if (!queue.length) {
      if (worker) idle = setTimeout(() => stop('Silero VAD idle timeout'), idleMs);
      return;
    }
    clearTimeout(idle);
    idle = null;
    const item = queue.shift();
    try {
      if (!worker) start();
    } catch (error) {
      item.reject(error);
      pump();
      return;
    }
    const id = ++nextId;
    let settled = false;
    const timeout = setTimeout(() => stop('Silero VAD timed out'), item.timeoutMs);
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (active && active.id === id) active = null;
      if (error) item.reject(error);
      else item.resolve(result);
      pump();
    };
    active = { id, finish };
    try {
      worker.postMessage({ id, op: item.op, ...item.payload }, item.transfer);
    } catch (error) {
      finish(error);
    }
  }

  function call(op, payload = {}, transfer = [], timeoutMs = scoreTimeoutMs) {
    return new Promise((resolve, reject) => {
      queue.push({ op, payload, transfer, timeoutMs, resolve, reject });
      pump();
    });
  }

  async function prepare() {
    if (worker && initialized) {
      await call('reset', {}, [], scoreTimeoutMs);
      return true;
    }
    await call('init', {}, [], initTimeoutMs);
    initialized = true;
    return true;
  }

  async function score(samples) {
    const copy = new Float32Array(samples.length);
    copy.set(samples);
    return call('score', { samples: copy }, [copy.buffer], scoreTimeoutMs);
  }

  return { prepare, score, dispose: () => stop() };
}

/**
 * Dictation phrase cutter for one recording session.
 * Starts `vadClient.prepare()` immediately; uses the energy cutter until Silero
 * is ready (and waits for any in-progress energy phrase to finish before
 * switching so words are never split). Falls back to the energy cutter on any
 * load or runtime failure.
 */
export function createDictationCutter({
  rate = RATE,
  vadClient,
  onDone = () => {},
  onState = () => {},
} = {}) {
  let energy = energyPhrases({ rate });
  const silero = probPhrases({ rate });
  let mode = 'energy';
  let pendingSwitch = false;
  let energySpeaking = false;
  let flushing = false;
  let discarded = false;
  let rest = new Float32Array(0);
  let chain = Promise.resolve();
  let inFlight = 0;
  let unscored = []; // Silero-mode chunks not yet through silero.pushBlock, oldest first

  function feedEnergy(frame) {
    const r = energy.push(frame);
    energySpeaking = r.speaking;
    onState({ level: r.level, speaking: r.speaking });
    for (const seg of r.done) onDone(seg);
  }

  function activateSilero() {
    if (flushing || discarded || mode === 'silero') return;
    pendingSwitch = false;
    rest = new Float32Array(0);
    silero.reset();
    mode = 'silero';
  }

  // The audio Silero has not scored yet goes to a fresh energy cutter (its
  // old pre-roll is from before the switch), so no speech is lost.
  function fallbackToEnergy(reason) {
    if (mode !== 'silero') return;
    console.warn('Dictation: Silero VAD stopped, using the loudness cutter:', reason?.message || reason);
    mode = 'energy';
    pendingSwitch = false;
    const left = [...unscored, rest];
    unscored = [];
    rest = new Float32Array(0);
    if (discarded) return;
    const partial = silero.flush();
    if (partial) onDone(partial);
    energy = energyPhrases({ rate });
    for (const frame of left) if (frame.length) feedEnergy(frame);
  }

  if (vadClient && rate === RATE) {
    let prep;
    try { prep = Promise.resolve(vadClient.prepare()); } catch (err) { prep = Promise.reject(err); }
    prep.then(() => {
      if (flushing || discarded) return;
      if (energySpeaking) pendingSwitch = true;
      else activateSilero();
    }).catch((err) => {
      console.warn('Dictation: Silero VAD not available, using the loudness cutter:', err?.message || err);
    });
  }

  return {
    get mode() { return mode; },

    push(frame) {
      if (flushing || discarded) return;
      if (mode === 'energy') {
        feedEnergy(frame);
        if (pendingSwitch && !energySpeaking) activateSilero();
        return;
      }

      // Silero mode: update the mic meter immediately, score 512-sample blocks asynchronously.
      onState({ level: rms(frame) });
      const all = rest.length ? concat([rest, frame]) : frame;
      const fullLen = all.length - (all.length % FRAME_SAMPLES);
      rest = all.slice(fullLen);
      if (fullLen === 0) return;

      const chunk = all.slice(0, fullLen);
      unscored.push(chunk);
      if (inFlight >= MAX_IN_FLIGHT) {
        fallbackToEnergy('scoring fell behind');
        return;
      }

      inFlight++;
      chain = chain.then(async () => {
        try {
          if (discarded || mode !== 'silero') return;
          const probs = await vadClient.score(chunk);
          if (discarded || mode !== 'silero') return;
          if (!probs || probs.length < chunk.length / FRAME_SAMPLES) throw new Error('Silero VAD returned too few scores');
          unscored.shift(); // this chunk (scoring runs in order)
          let speaking = false;
          for (let i = 0, k = 0; i < chunk.length; i += FRAME_SAMPLES, k++) {
            const r = silero.pushBlock(chunk.subarray(i, i + FRAME_SAMPLES), probs[k]);
            speaking = r.speaking;
            for (const seg of r.done) onDone(seg);
          }
          onState({ speaking });
        } catch (err) {
          fallbackToEnergy(err);
        } finally {
          inFlight--;
        }
      });
    },

    // the phrase in progress of the cutter at work (see vad.js)
    partial() {
      return discarded ? null : (mode === 'energy' ? energy : silero).partial();
    },

    notSpeech(samples) {
      if (mode === 'energy') energy.notSpeech(samples);
      else silero.notSpeech(samples);
    },

    async flush() {
      if (flushing || discarded) return null;
      flushing = true;
      if (mode === 'silero') {
        await chain;
        if (discarded) return null;
        if (mode === 'silero') {
          const last = silero.flush(rest);
          rest = new Float32Array(0);
          if (last) onDone(last);
          return last;
        }
      }
      if (discarded) return null;
      const last = energy.flush();
      if (last) onDone(last);
      return last;
    },

    discard() {
      discarded = true;
      flushing = true;
      pendingSwitch = false;
      rest = new Float32Array(0);
      unscored = [];
    },
  };
}
