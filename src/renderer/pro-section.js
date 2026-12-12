// Settings → StudyNotes Pro: what Pro adds next to what is free, and the way to
// enter a key.
import { compareRows } from '../shared/pro-features.js';
import { icon } from './icons.js';
import { h } from './ui.js';
import { getPro } from './pro-purchase.js';

// Sparkles that leave the logo, and stars that twinkle around it.
function sparkles() {
  const field = h('div', { class: 'pro-burst', 'aria-hidden': 'true' });
  const random = (from, to) => from + Math.random() * (to - from);
  for (let i = 0; i < 40; i++) {
    const angle = (i + random(0, .8)) / 40 * Math.PI * 2;
    const reach = random(80, 300);
    field.append(h('i', { class: 'pro-fly', style: {
      '--x': `${Math.cos(angle) * reach}px`, '--y': `${Math.sin(angle) * reach * .48}px`,
      '--s': String(random(.5, 1.15)), animationDelay: `${-random(0, 4)}s`, animationDuration: `${random(3, 5)}s`,
    } }));
  }
  for (let i = 0; i < 36; i++) {
    field.append(h('i', { class: 'pro-twinkle', style: {
      left: `${random(1, 98)}%`, top: `${random(2, 94)}%`, '--s': String(random(.35, .9)), animationDelay: `${-random(0, 3)}s`,
    } }));
  }
  return field;
}

const yes = () => h('span', { class: 'pro-yes', role: 'img', 'aria-label': 'Included', html: icon('check', 13) });
const no = () => h('span', { class: 'pro-no', role: 'img', 'aria-label': 'Not included' });
const column = (mark) => h('td', { class: 'pro-column' }, mark);

function comparison(info) {
  const { pro, free } = compareRows(info);
  return h('table', { class: 'pro-compare' },
    h('thead', {}, h('tr', {},
      h('th', { scope: 'col' }, h('span', { class: 'pro-sr' }, 'Feature')),
      h('th', { scope: 'col' }, h('span', { class: 'pro-tier pro-tier-free' }, 'Free')),
      h('th', { scope: 'col', class: 'pro-column' }, h('span', { class: 'pro-tier pro-tier-pro no-i18n' }, 'Pro')))),
    h('tbody', {},
      pro.map((feature) => h('tr', { class: 'pro-feature' },
        h('th', { scope: 'row' }, h('div', { class: 'pro-feature-label' },
          h('span', { class: `pro-tile pro-tile-${feature.icon}`, html: icon(feature.icon, 20) }),
          h('div', {}, h('div', { class: 'pro-feature-name' }, feature.name), h('div', { class: 'pro-feature-description' }, feature.what)))),
        h('td', {}, no()), column(yes()))),
      free.map((feature) => h('tr', { class: 'pro-basic' },
        h('th', { scope: 'row' }, feature.name), h('td', {}, yes()), column(yes())))));
}

export function proSection(app, openKey, replay) {
  const state = app.info.pro;
  const active = app.hasPro();
  const desktop = app.info.platform !== 'web' && app.info.platform !== 'android';
  return h('div', { class: 'pro-page' },
    h('header', { class: 'pro-page-hero' }, sparkles(),
      h('div', { class: 'pro-logo', html: icon('proNib', 52) }),
      h('h2', { class: 'pro-headline no-i18n' }, 'StudyNotes ', h('span', { class: 'pro-badge' }, 'PRO')),
      h('p', { class: 'pro-lead' }, active
        ? [h('span', {}, 'Pro is active'), state.name ? h('span', { class: 'pro-licensee no-i18n' }, ' · ', state.name) : null]
        : desktop ? 'AI, dictation and live handwriting. One purchase unlocks Pro for good.' : 'One purchase unlocks Pro for good.'),
      active ? h('button', { type: 'button', class: 'pro-key-link', onclick: replay }, 'Play the unlock animation') : null),
    comparison(app.info),
    active ? null : h('footer', { class: 'pro-controls' },
      h('button', { type: 'button', class: 'pro-cta', onclick: e => getPro(app, openKey, e.currentTarget) }, 'Get StudyNotes Pro'),
      h('div', { class: 'pro-purchase' },
        h('button', { type: 'button', class: 'pro-key-link', onclick: openKey }, 'I have a key'),
        h('span', { 'aria-hidden': 'true' }, ' · '), h('span', {}, 'one-time purchase'))));
}
