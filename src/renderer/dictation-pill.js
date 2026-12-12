// The recording pill of the dictation: cancel, a dot, the time, the level of
// the microphone as moving bars, accept. While the text is being made the same
// pill shows a busy state (nothing moves around). It never takes the keyboard
// focus: the caret stays where the words will go.
import { h } from './ui.js';
import { icon } from './icons.js';
import { t as tr } from './i18n.js';
import pillMod from '../shared/dictation-pill.js';

const { timerText, meter } = pillMod;
const BARS = 26;
const TICK_MS = 70;
const BOTTOM = 54; // px above the bottom of the page area (see .dict-pill.float)

/**
 * onCancel / onAccept: the buttons (and Esc cancels); alive(): false when the
 * place of the pill is gone, which ends the dictation; avoid(): the element
 * the pill should not cover (floating pills only).
 */
export function dictationPill({ app, onCancel, onAccept, alive = () => true, avoid = null }) {
  const bars = Array.from({ length: BARS }, () => h('i'));
  const heights = new Array(BARS).fill(0);
  const dot = h('span', { class: 'pill-dot', 'aria-hidden': 'true' });
  const time = h('span', { class: 'pill-time', role: 'timer', 'aria-label': tr('Recording time') }, '0:00');
  const wave = h('span', { class: 'pill-wave', 'aria-hidden': 'true' }, ...bars);
  const busyText = h('span', { class: 'pill-busy-text' }, tr('Making the text…'));
  const status = h('span', { class: 'pill-status', role: 'status', 'aria-live': 'polite' });
  const cancel = h('button', { type: 'button', class: 'pill-btn pill-cancel', title: tr('Cancel (Esc)'), 'aria-label': tr('Cancel dictation'), html: icon('close', 14), onclick: () => onCancel() });
  const accept = h('button', { type: 'button', class: 'pill-btn pill-ok', title: tr('Insert the text'), 'aria-label': tr('Finish and insert the text'), html: icon('check', 14), onclick: () => onAccept() });
  const el = h('div', { class: 'dict-pill', role: 'group', 'aria-label': tr('Dictation'), dataset: { state: 'recording' } },
    cancel, dot, time, h('span', { class: 'pill-mid' }, wave, busyText), accept, status);
  el.addEventListener('mousedown', (e) => e.preventDefault()); // keeps the caret in the text box

  const started = performance.now();
  let level = 0;
  let shown = 0;
  let busy = false;
  let timer = null;
  let lost = false;

  const draw = () => {
    for (let i = 0; i < BARS; i++) bars[i].style.transform = `scaleY(${(0.12 + 0.88 * heights[i]).toFixed(3)})`;
  };
  const tick = () => {
    if (!alive()) { if (!lost) { lost = true; onCancel(); } return; }
    if (busy) return;
    const elapsed = timerText(performance.now() - started);
    if (time.textContent !== elapsed) time.textContent = elapsed;
    shown += (meter(level) - shown) * 0.55; // the level arrives a few times a second: glide between
    heights.shift();
    heights.push(shown);
    draw();
    if (avoid) {
      // where it would sit at the bottom: if that covers the box being written, it goes to the top
      const box = avoid();
      const a = box?.isConnected ? box.getBoundingClientRect() : null;
      const host = el.offsetParent?.getBoundingClientRect();
      if (a && host && el.offsetWidth) {
        const w = el.offsetWidth, hh = el.offsetHeight, bottom = host.bottom - BOTTOM;
        const mid = host.left + host.width / 2;
        el.classList.toggle('top', a.bottom > bottom - hh - 8 && a.top < bottom + 8 && a.right > mid - w / 2 - 8 && a.left < mid + w / 2 + 8);
      }
    }
  };
  timer = setInterval(tick, TICK_MS);
  draw();

  // Foreground menus and dialogs handle their own Escape.
  const onKey = (e) => {
    if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.shiftKey || e.metaKey || e.isComposing) return;
    if (app.shortcutCapture) return;
    const overlays = document.querySelectorAll('.modal-backdrop, .menu, [role="menu"], [role="dialog"], dialog[open]');
    if ([...overlays].some((el) => el.checkVisibility())) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    onCancel();
  };
  window.addEventListener('keydown', onKey, true);
  // the words for a screen reader, set after the region is in the page
  const announce = setTimeout(() => { if (!busy) status.textContent = tr('Recording'); }, 60);

  return {
    el,
    level(v) { level = v; },
    busy() {
      if (busy) return;
      busy = true;
      el.dataset.state = 'busy';
      accept.disabled = true;
      status.textContent = tr('Making the text…');
    },
    destroy() {
      clearTimeout(announce);
      clearInterval(timer);
      window.removeEventListener('keydown', onKey, true);
      el.remove();
    },
  };
}
