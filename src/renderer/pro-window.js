import { PRO_FEATURES } from '../shared/pro-features.js';
import { icon } from './icons.js';
import { h, modal } from './ui.js';

let current;

function stars(unlocked) {
  const field = h('div', { class: 'pro-stars', 'aria-hidden': 'true' });
  for (let i = 0; i < (unlocked ? 80 : 60); i++) {
    field.append(h('i', {
      class: i < (unlocked ? 18 : 26) ? 'pro-sparkle' : null,
      style: { left: Math.random() * 100 + '%', top: Math.random() * 100 + '%', animationDelay: -Math.random() * 3 + 's' },
    }));
  }
  return field;
}

function featureRow(feature, index, active, unlocked) {
  const lock = h('span', { class: 'pro-lock', html: icon('proLock', 20) });
  const check = h('span', { class: 'pro-check', html: icon('check', 16) });
  return h('li', { class: 'pro-feature', style: { '--pro-delay': 1 + index * .32 + 's' } },
    h('span', { class: `pro-tile pro-tile-${feature.icon}`, html: icon(feature.icon, unlocked ? 27 : 32) }),
    h('div', {}, h('div', { class: 'pro-feature-name' }, feature.name),
      unlocked ? null : h('div', { class: 'pro-feature-description' }, feature.what)),
    h('span', { class: 'pro-feature-state', 'aria-hidden': 'true' },
      !active || unlocked ? lock : null, active ? check : null));
}

export function showProWindow(state, { openKey, unlocked = false } = {}) {
  current?.close();
  const opener = document.activeElement;
  const active = unlocked || !!state?.pro;
  const title = unlocked ? 'Pro is unlocked' : 'StudyNotes Pro';
  const close = () => current?.close();
  const enterKey = () => { close(); openKey?.(); };
  const content = h('div', { class: 'pro-content' },
    h('header', { class: 'pro-hero' },
      h('div', { class: 'pro-logo', html: icon('proNib', unlocked ? 60 : 58) }),
      h('h1', {}, unlocked ? title : ['StudyNotes ', h('span', { class: 'pro-badge no-i18n' }, 'PRO')]),
      h('p', { class: 'pro-lead' }, unlocked ? 'Thank you for supporting StudyNotes. Everything below is yours, for good.'
        : active ? [h('span', {}, 'Pro is active'), state.name ? h('span', { class: 'pro-licensee no-i18n' }, ' · ', state.name) : null]
          : 'AI, dictation and live handwriting. One purchase unlocks Pro for good.')),
    unlocked ? null : h('h2', { class: 'pro-section-label' }, "What's included"),
    h('ul', { class: 'pro-feature-list' }, ...PRO_FEATURES.map((f, index) => featureRow(f, index, active, unlocked))),
    unlocked ? h('footer', { class: 'pro-controls', style: { '--pro-ready': 1.6 + PRO_FEATURES.length * .27 + 's' } },
      h('button', { type: 'button', class: 'pro-cta' }, 'Start using Pro'))
      : active ? null : h('footer', { class: 'pro-controls' },
        h('button', { type: 'button', class: 'pro-cta', onclick: enterKey }, 'Get StudyNotes Pro'),
        h('div', { class: 'pro-purchase' },
          h('button', { type: 'button', class: 'pro-key-link', onclick: enterKey }, 'I have a key'),
          h('span', { 'aria-hidden': 'true' }, ' · '), h('span', {}, 'one-time purchase'))));

  const body = h('div', { class: 'pro-screen', onclick: unlocked ? close : null },
    stars(unlocked),
    unlocked ? null : h('button', { type: 'button', class: 'pro-close', 'aria-label': 'Close', html: icon('close', 20), onclick: close }),
    content);
  current = modal({
    title, body,
    onClose: () => {
      current = null;
      const front = [...document.querySelectorAll('.modal-backdrop > .modal')].at(-1);
      if (opener?.isConnected && opener.tabIndex >= 0 && !opener.matches(':disabled') &&
          opener.checkVisibility({ visibilityProperty: true }) && (!front || front.contains(opener))) {
        opener.focus({ preventScroll: true });
      }
      if (front && !front.contains(document.activeElement)) front.focus({ preventScroll: true });
    },
  });
  current.box.classList.add('pro-window');
  current.box.classList.toggle('pro-unlock', unlocked);
  current.box.parentElement.classList.add('pro-backdrop');
}

export function onProTransition(state) {
  if (state.pro) showProWindow(state, { unlocked: true });
  else current?.close();
}
