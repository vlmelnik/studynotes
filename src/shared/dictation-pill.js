'use strict';
// The recording pill of the dictation (src/renderer/dictation-pill.js) and the
// key that starts it: the parts that are plain decisions, without a screen.

/** A key held longer than this records while it is held (shorter: a tap). */
const HOLD_MS = 400;

/** The elapsed time as m:ss. */
function timerText(ms) {
  const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The microphone level (0 … about 0.3) as a bar height from 0 to 1. */
function meter(level) {
  return Math.max(0, Math.min(1, (Number(level) || 0) * 12));
}

/**
 * What the dictation key does where it was pressed.
 *   target: where the keyboard focus is – 'chat' (the chat composer), 'note'
 *     (a text box being edited) or null (the page, or nothing)
 *   chatVisible: the chat composer is on the screen
 *   selected: objects are selected on the page
 *   duplicateKey: the key also duplicates the selection (Ctrl+Shift+D as it comes)
 * Returns 'chat', 'note', 'duplicate' or 'none'.
 */
function dictateAction({ target = null, chatVisible = false, selected = false, duplicateKey = false } = {}) {
  if (target === 'chat' || target === 'note') return target;
  if (duplicateKey && selected) return 'duplicate';
  return chatVisible ? 'chat' : 'none';
}

/**
 * Tap or hold. press(now, recording) on every new key press (not on repeats),
 * release(now) when the key goes up, blur() when the window loses the focus.
 * Each returns 'start', 'stop' or null.
 *   - not recording: the press starts; a release after HOLD_MS (the key was held) stops,
 *     a quick release leaves it recording (a tap)
 *   - recording: the press stops (a tap); the release that follows does nothing
 *   - the window loses focus while the key is down: stops
 */
function createHoldTracker(holdMs = HOLD_MS) {
  let downAt = null;
  let starter = false; // this press started the recording
  return {
    get down() { return downAt !== null; },
    press(now, recording) {
      if (downAt !== null) return null; // key repeat
      downAt = now;
      starter = !recording;
      return recording ? 'stop' : 'start';
    },
    release(now) {
      if (downAt === null) return null;
      const held = now - downAt;
      downAt = null;
      return starter && held >= holdMs ? 'stop' : null;
    },
    blur() {
      if (downAt === null) return null;
      downAt = null;
      return starter ? 'stop' : null;
    },
  };
}

/**
 * "Send" pressed while recording: the recording ends, its text goes into the
 * box, then the message is sent – once. ask() when Send or Enter is pressed
 * (false if already asked), cancel() if the recording is cancelled,
 * settle(hasContent) when it is over (true = send now).
 */
function createSendLatch() {
  let asked = false;
  return {
    get asked() { return asked; },
    ask() { if (asked) return false; asked = true; return true; },
    cancel() { asked = false; },
    settle(hasContent) {
      const send = asked && !!hasContent;
      asked = false;
      return send;
    },
  };
}

module.exports = { HOLD_MS, timerText, meter, dictateAction, createHoldTracker, createSendLatch };
