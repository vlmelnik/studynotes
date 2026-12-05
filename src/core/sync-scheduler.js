'use strict';

const AUTO_MS = 15 * 60 * 1000;

class SyncScheduler {
  constructor() {
    this.running = null;
    this.timer = null;
  }

  // A call while a sync is running gets a fresh one right after it (that one
  // sees the files saved in the meantime, e.g. the last edits before closing).
  sync(opts = {}) {
    if (this.running) {
      this.nextOpts = opts;
      if (!this.next) {
        this.next = this.running.catch(() => {}).then(() => {
          this.next = null;
          return this._startPass(this.nextOpts);
        });
      }
      return this.next;
    }
    return this._startPass(opts);
  }

  _startPass(opts) {
    this.running = this._sync(opts).finally(() => {
      // Keep requests queued until the next pass takes over running.
      if (!this.next) this.running = null;
    });
    return this.running;
  }

  // Ask the app to save open notebooks before each automatic pass.
  startTimer(tick) {
    this.stopTimer();
    this.timer = setInterval(tick, AUTO_MS);
    this._first = setTimeout(tick, 5000);
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    clearTimeout(this._first);
    this.timer = null;
    this._first = null;
  }
}

module.exports = { SyncScheduler };
