// The full-screen celebration when Pro is unlocked. What Pro is and how to get
// it is a section of Settings (pro-section.js).
import { PRO_FEATURES } from '../shared/pro-features.js';
import { icon } from './icons.js';
import { h, modal } from './ui.js';

let current;

export function afterProUnlock(fn) {
  if (current) current.afterClose = fn;
  else fn();
}

function stars() {
  const field = h('div', { class: 'pro-stars', 'aria-hidden': 'true' });
  for (let i = 0; i < 80; i++) {
    field.append(h('i', {
      class: i < 18 ? 'pro-sparkle' : null,
      style: { left: Math.random() * 100 + '%', top: Math.random() * 100 + '%', animationDelay: -Math.random() * 3 + 's' },
    }));
  }
  return field;
}

function featureRow(feature, index) {
  return h('li', { class: 'pro-feature', style: { '--pro-delay': 1 + index * .32 + 's' } },
    h('span', { class: `pro-tile pro-tile-${feature.icon}`, html: icon(feature.icon, 27) }),
    h('div', {}, h('div', { class: 'pro-feature-name' }, feature.name)),
    h('span', { class: 'pro-feature-state', 'aria-hidden': 'true' },
      h('span', { class: 'pro-lock', html: icon('proLock', 20) }), h('span', { class: 'pro-check', html: icon('check', 16) })));
}

/** `replay`: asked for by the user, so it plays in full whatever the animation setting is. */
export function showProUnlocked({ replay = false } = {}) {
  current?.close();
  const opener = document.activeElement;
  const title = 'Pro is unlocked';
  const close = () => current?.close();
  const content = h('div', { class: 'pro-content' },
    h('header', { class: 'pro-hero' },
      h('div', { class: 'pro-logo', html: icon('proNib', 60) }),
      h('h1', {}, title),
      h('p', { class: 'pro-lead' }, 'Thank you for supporting StudyNotes. Everything below is yours, for good.')),
    h('ul', { class: 'pro-feature-list' }, ...PRO_FEATURES.map(featureRow)),
    h('footer', { class: 'pro-controls', style: { '--pro-ready': 1.6 + PRO_FEATURES.length * .27 + 's' } },
      h('button', { type: 'button', class: 'pro-cta' }, 'Start using Pro')));

  const body = h('div', { class: 'pro-screen', onclick: close }, stars(), content);
  current = modal({
    title, body,
    onClose: () => {
      const afterClose = current?.afterClose;
      current = null;
      const front = [...document.querySelectorAll('.modal-backdrop > .modal')].at(-1);
      if (opener?.isConnected && opener.tabIndex >= 0 && !opener.matches(':disabled') &&
          opener.checkVisibility({ visibilityProperty: true }) && (!front || front.contains(opener))) {
        opener.focus({ preventScroll: true });
      }
      if (front && !front.contains(document.activeElement)) front.focus({ preventScroll: true });
      afterClose?.();
    },
  });
  current.box.classList.add('pro-window', 'pro-unlock');
  current.box.parentElement.classList.add('pro-backdrop');
  if (replay) current.box.parentElement.dataset.motion = 'full';
}

export function onProTransition(state) {
  if (state.pro) showProUnlocked();
  else current?.close();
}
