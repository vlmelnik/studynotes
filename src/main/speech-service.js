'use strict';
// Speech recordings of all windows (main process), on one SpeechClient:
// - one dictation at a time, with a session id. A window that starts one while
//   another window dictates takes over; the earlier one ends with the text
//   heard so far, which its window gets with a clear message.
// - audio files of the chat in pieces (speech-audio.js splitAudio), one after
//   the other, so a dictation started meanwhile waits for one piece at most;
//   a file removed from the chat stops at the next piece.

const { splitAudio } = require('./speech-audio');

const ANOTHER_WINDOW = 'Dictation went on in another window; the text said here so far is inserted.';
const KEEP_ENDED = 8; // texts of taken-over dictations waiting for their window

class SpeechService {
  /** request(opts) → the engine request (model, device, options) or throws (no Pro, no model). */
  constructor({ client, request }) {
    this.client = client;
    this.request = request;
    this.session = null; // { id }
    this.seq = 0;
    this.ended = new Map(); // session id → text heard before another window took over
    this.running = new Set(); // file jobs under way
    this.cancelled = new Set(); // file jobs removed from the chat
  }

  async begin(opts = {}) {
    const id = ++this.seq;
    const earlier = this.session;
    this.session = { id };
    if (earlier) await this.endEarlier(earlier);
    try {
      const req = await this.request(opts);
      const res = await this.client.begin(req);
      return { ...res, session: id };
    } catch (err) {
      if (this.session?.id === id) this.session = null;
      throw err;
    }
  }

  async endEarlier(earlier) {
    let text = '';
    try { text = await this.client.finish(); } catch { /* nothing kept */ }
    this.ended.set(earlier.id, String(text || ''));
    while (this.ended.size > KEEP_ENDED) this.ended.delete(this.ended.keys().next().value);
  }

  current(id) { return !!this.session && this.session.id === id; }

  stale(id) {
    if (this.ended.has(id)) return { ended: true, message: ANOTHER_WINDOW };
    throw new Error('There is no dictation running.');
  }

  async feed(id, pcm) {
    if (!this.current(id)) return this.stale(id);
    return this.client.feed(pcm);
  }

  /** → { text } or, for a dictation another window took over, { text, ended: true }. */
  async finish(id) {
    if (!this.current(id)) {
      this.stale(id);
      const text = this.ended.get(id);
      this.ended.delete(id);
      return { text, ended: true };
    }
    this.session = null;
    return { text: await this.client.finish() };
  }

  async cancel(id) {
    if (!this.current(id)) { this.ended.delete(id); return; }
    this.session = null;
    await this.client.cancel();
  }

  /** An audio file: → { text, language } or { cancelled: true }; progress(fraction). */
  async transcribeFile(pcm, opts = {}, { job, progress = () => {} } = {}) {
    if (job) this.running.add(job);
    try {
      const req = await this.request(opts);
      const pieces = splitAudio(pcm);
      const texts = [];
      for (let i = 0; i < pieces.length; i++) {
        if (job && this.cancelled.has(job)) return { cancelled: true };
        const [a, b] = pieces[i];
        const text = await this.client.transcribe(pcm.subarray(a, b), req);
        if (text) texts.push(text);
        progress((i + 1) / pieces.length);
      }
      if (job && this.cancelled.has(job)) return { cancelled: true };
      return { text: texts.join(' '), language: req.language === 'auto' ? null : req.language };
    } finally {
      if (job) { this.running.delete(job); this.cancelled.delete(job); }
    }
  }

  cancelFile(job) { if (this.running.has(job)) this.cancelled.add(job); }
}

module.exports = { SpeechService, ANOTHER_WINDOW };
