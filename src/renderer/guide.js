import { GUIDE_ENTRIES, GUIDE_MEDIA_BASE } from '../shared/guide.js';
import { t } from './i18n.js';
import { h } from './ui.js';

const CAPABILITIES = {
  handwriting: 'inkToText',
  drive: 'driveSync',
  backups: 'backups',
  bgRemove: 'bgRemove',
};
const DESKTOP_ONLY = new Set(['recognize-text', 'study-roles', 'dictation', 'liveInk', 'editableScans', 'mcp']);
const SEARCH = 'Search the guide';

export function guideView(app, id, openPro) {
  const entries = GUIDE_ENTRIES.filter((entry) => (
    (!CAPABILITIES[entry.id] || app.hasCap(CAPABILITIES[entry.id])) &&
    (entry.id !== 'study-capture' || app.info.platform === 'win32') &&
    ((app.info.platform !== 'web' && app.info.platform !== 'android') || !DESKTOP_ONLY.has(entry.id))
  ));
  const groups = [...new Set(entries.map((entry) => entry.group))];
  const field = h('input', { type: 'search', placeholder: SEARCH, 'aria-label': SEARCH, tabindex: '0' });
  const list = h('nav', { class: 'guide-list', 'aria-label': 'Guide topics' });
  const detail = h('article', { class: 'guide-detail' });
  const element = h('div', { class: 'guide' }, h('div', {}, field, list), detail);
  let selected = entries.find((entry) => entry.id === id);
  let clip;

  function dispose() {
    clip?.controller.abort();
    if (clip?.url) URL.revokeObjectURL(clip.url);
    if (clip) {
      clip.video.removeAttribute('src');
      clip.video.load();
    }
    clip = null;
  }

  function renderList() {
    const query = field.value.trim().toLowerCase();
    list.replaceChildren();
    for (const group of groups) {
      const matches = entries.filter((entry) => entry.group === group &&
        [entry.group, entry.title, entry.text].some((text) =>
          text.toLowerCase().includes(query) || t(text).toLowerCase().includes(query)));
      if (!matches.length) continue;
      list.append(h('section', {}, h('h3', {}, group), matches.map((entry) =>
        h('button', { type: 'button', dataset: { id: entry.id }, 'aria-current': entry === selected ? 'true' : null,
          onclick: (event) => {
            list.querySelector('[aria-current]')?.removeAttribute('aria-current');
            event.currentTarget.setAttribute('aria-current', 'true');
            selected = entry;
            renderDetail();
          } }, h('span', {}, entry.title), entry.pro ? app.proTag() : null))));
    }
    if (!list.childElementCount) list.append(h('p', { class: 'hint', role: 'status' }, 'No matching features'));
  }

  async function loadClip(entry, holder) {
    const controller = new AbortController();
    const failed = () => {
      if (!controller.signal.aborted) {
        dispose();
        holder.replaceChildren(h('small', { class: 'hint', role: 'status' }, 'The clip needs an internet connection'));
      }
    };
    const video = h('video', { autoplay: true, loop: true, muted: true, playsinline: true, controls: true,
      'aria-label': entry.title, onerror: failed });
    video.muted = true;
    clip = { controller, video };
    try {
      // Fetch without Chromium's disk cache, then play from an in-memory URL.
      const response = await fetch(GUIDE_MEDIA_BASE + entry.media, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Clip unavailable');
      const data = await response.blob();
      if (controller.signal.aborted) return;
      clip.url = URL.createObjectURL(data);
      video.src = clip.url;
      holder.replaceChildren(video);
    } catch {
      failed();
    }
  }

  function renderDetail() {
    dispose();
    const holder = h('div');
    detail.dataset.id = selected?.id || '';
    detail.replaceChildren(...(selected ? [
      h('h3', {}, selected.title, selected.pro ? app.proTag() : null),
      h('p', {}, selected.text),
      holder,
      ...(selected.pro && !app.hasPro() ? [h('button', { class: 'btn small', onclick: openPro }, 'Get StudyNotes Pro')] : []),
    ] : [h('p', { class: 'hint' }, 'Choose a feature to learn how it works.')]));
    if (selected?.media) loadClip(selected, holder);
  }

  field.addEventListener('input', renderList);
  renderList();
  renderDetail();
  return { element, dispose, focus: () => field.focus({ preventScroll: true }) };
}
