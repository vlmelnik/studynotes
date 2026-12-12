import { GUIDE_ENTRIES, GUIDE_MEDIA_BASE } from '../shared/guide.js';
import { t as tr } from './i18n.js';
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
  const field = h('input', { type: 'search', class: 'input', placeholder: SEARCH, 'aria-label': SEARCH, tabindex: '0' });
  const list = h('nav', { class: 'guide-list', 'aria-label': 'Guide topics' });
  const detail = h('article', { class: 'guide-detail' });
  const element = h('div', { class: 'guide' }, h('div', {}, field, list), detail);
  let selected = entries.find((entry) => entry.id === id);
  let media;

  function dispose() {
    media?.controller.abort();
    if (media?.url) URL.revokeObjectURL(media.url);
    if (media?.element.tagName === 'VIDEO') {
      media.element.removeAttribute('src');
      media.element.load();
    }
    media = null;
  }

  function renderList() {
    const query = field.value.trim().toLowerCase();
    list.replaceChildren();
    for (const group of groups) {
      const matches = entries.filter((entry) => entry.group === group &&
        [entry.group, entry.title, entry.text].some((text) =>
          text.toLowerCase().includes(query) || tr(text).toLowerCase().includes(query)));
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

  // The response with its download progress shown in `bar` (when the size is known).
  async function receive(response, bar, label, text) {
    const total = Number(response.headers.get('content-length'));
    if (!total || !response.body) return response.blob();
    bar.classList.remove('unknown');
    const reader = response.body.getReader();
    const parts = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      received += value.length;
      const percent = Math.min(100, Math.round(received / total * 100));
      bar.firstChild.style.width = `${percent}%`;
      bar.setAttribute('aria-valuenow', String(percent));
      label.textContent = `${tr(text)} ${percent}%`;
    }
    return new Blob(parts, { type: response.headers.get('content-type') || '' });
  }

  // A clip (.webm) or a screenshot (.webp), in a box of its final shape.
  async function loadMedia(entry, holder) {
    const still = entry.media.endsWith('.webp');
    const text = still ? 'Loading the picture…' : 'Loading the clip…';
    const controller = new AbortController();
    const label = h('span', { class: 'no-i18n' }, tr(text));
    const bar = h('div', { class: 'guide-progress unknown', role: 'progressbar', 'aria-label': text, 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i'));
    const loading = h('div', { class: 'guide-loading' }, h('span', { class: 'guide-spinner', 'aria-hidden': 'true' }), label, bar);
    const failed = () => {
      if (!controller.signal.aborted) {
        dispose();
        holder.replaceChildren(h('small', { class: 'hint', role: 'status' },
          still ? 'The picture needs an internet connection' : 'The clip needs an internet connection'));
      }
    };
    const element = still ? h('img', { alt: entry.title, hidden: true, onerror: failed })
      : h('video', { autoplay: true, loop: true, muted: true, playsinline: true, controls: true, hidden: true,
        'aria-label': entry.title, onerror: failed });
    element.addEventListener(still ? 'load' : 'loadeddata', () => { element.hidden = false; loading.remove(); }, { once: true });
    if (!still) element.muted = true;
    media = { controller, element };
    holder.replaceChildren(loading, element);
    try {
      // Fetch without Chromium's disk cache, then show from an in-memory URL.
      const response = await fetch(GUIDE_MEDIA_BASE + entry.media, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      });
      if (!response.ok) throw new Error('Media unavailable');
      const data = await receive(response, bar, label, text);
      if (controller.signal.aborted) return;
      media.url = URL.createObjectURL(data);
      element.src = media.url;
    } catch {
      failed();
    }
  }

  function renderDetail() {
    dispose();
    const holder = h('div', { class: 'guide-media' });
    detail.dataset.id = selected?.id || '';
    detail.replaceChildren(...(selected ? [
      h('h3', {}, selected.title, selected.pro ? app.proTag() : null),
      h('p', {}, selected.text),
      holder,
      ...(selected.pro && !app.hasPro() ? [h('button', { class: 'btn small', onclick: openPro }, 'Get StudyNotes Pro')] : []),
    ] : [h('p', { class: 'hint' }, 'Choose a feature to learn how it works.')]));
    detail.scrollTop = 0;
    if (selected) loadMedia(selected, holder);
  }

  field.addEventListener('input', renderList);
  renderList();
  renderDetail();
  return { element, dispose, focus: () => field.focus({ preventScroll: true }) };
}
