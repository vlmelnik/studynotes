// Small UI helpers: element builder, menus, modal dialogs, toasts.
import { icon } from './icons.js';

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith('--')) el.style.setProperty(prop, val); else el.style[prop] = val;
      }
    }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export function iconButton(name, title, onClick, cls = '') {
  return h('button', { class: `icon-btn ${cls}`, title, 'aria-label': title, html: icon(name), onclick: onClick });
}

// Shortcut key for any keyboard layout. A Latin letter counts as printed on
// the key (German QWERTZ: Ctrl+Z is the key labelled Z, which sits where the
// US Y is). Other letters (Russian: я, ч, …) use the key's position, so the
// key in the "Z" place still gives 'z'.
export function shortcutKey(e) {
  const key = (e.key || '').toLowerCase();
  if (/^[a-z]$/.test(key)) return key;
  // Windows' own key code (what Word & co. use): with a Russian layout the
  // key in the Z place is still "Z" – also for keys sent by tablet drivers
  if (e.keyCode >= 65 && e.keyCode <= 90) return String.fromCharCode(e.keyCode + 32);
  if (/^Key[A-Z]$/.test(e.code || '')) return e.code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(e.code || '')) return e.code.slice(5);
  return (e.key || '').toLowerCase();
}

export function shortcutBinding(e) {
  const k = shortcutKey(e);
  const named = { ' ': 'Space', '+': 'Plus' };
  const key = named[k] || (k.length === 1 ? k.toUpperCase() : e.key.replace(/^Arrow/, ''));
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
}

// ---------- context / dropdown menus ----------
let openMenu = null;
let openMenuAnchor = null;

export function isMenuOpen() { return !!openMenu?.isConnected; }

export function closeMenuIn(container, except) {
  if (openMenu !== except && openMenuAnchor && container.contains(openMenuAnchor)) closeMenu();
}

export function closeMenu() {
  if (!openMenu) return;
  const menu = openMenu;
  openMenu = null;
  openMenuAnchor = null;
  menu.remove();
  menu.dispatchEvent(new Event('menuclose'));
}

/** items: [{label, icon, onClick, danger, disabled, submenu:[...]} | 'sep'] */
// Is the element on a dark surface (the floating bars)? Menus opened from it are dark too.
function onDark(el) {
  for (let e = el; e && e !== document.body; e = e.parentElement) {
    const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(getComputedStyle(e).backgroundColor);
    if (!m || (m[4] !== undefined && Number(m[4]) < 0.5)) continue;
    return 0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3] < 110;
  }
  return false;
}

/** opts: { search: placeholder text – a filter field on top } */
export function showMenu(items, x, y, anchor, opts = {}) {
  closeMenu();
  const menu = h('div', { class: opts.choices ? 'menu choices-menu' : 'menu', role: 'menu', tabindex: opts.choices ? -1 : null });
  if (opts.dark || (anchor && onDark(anchor))) menu.classList.add('dark-menu');
  const build = (list, container) => {
    for (const it of list) {
      if (it === 'sep') {
        // Entries a platform lacks leave no doubled or leading divider behind.
        const last = container.lastElementChild;
        if (last && !last.classList.contains('menu-sep')) container.append(h('div', { class: 'menu-sep' }));
        continue;
      }
      if (it.header) { container.append(h('div', { class: 'menu-header' }, it.header)); continue; }
      const btn = h('button', {
        class: `menu-item${it.danger ? ' danger' : ''}${it.checked ? ' checked' : ''}${it.accent ? ' accent' : ''}`,
        disabled: it.disabled,
        role: opts.choices ? 'menuitemradio' : 'menuitem',
        'aria-checked': opts.choices ? String(!!it.checked) : null,
        tabindex: opts.choices ? -1 : null,
        dataset: it.value === undefined ? null : { value: it.value },
      }, it.icon || it.iconHtml ? h('span', { class: 'mi-icon', html: it.iconHtml || icon(it.icon, 18) }) : h('span', { class: 'mi-icon' }), h('span', { class: `mi-label${it.literal ? ' no-i18n' : ''}`, style: it.labelStyle || {} }, it.label),
      it.shortcut ? h('kbd', { class: 'mi-shortcut' }, it.shortcut) : null,
      it.checked && !it.icon && opts.showCheckmark !== false ? h('span', { class: 'mi-tick', html: icon('check', 15) }) : null);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (opts.choices) anchor.focus({ preventScroll: true });
        closeMenu();
        it.onClick && it.onClick();
      });
      container.append(btn);
    }
    if (container.lastElementChild?.classList.contains('menu-sep')) container.lastElementChild.remove();
  };
  if (opts.search) {
    // a filter on top: items whose label does not match hide, and so do group headers left empty
    const field = h('input', { class: 'menu-search', type: 'search', placeholder: opts.search, 'aria-label': opts.search });
    field.addEventListener('input', () => {
      const q = field.value.trim().toLowerCase();
      let header = null, shown = 0;
      const close = () => { if (header) header.hidden = !shown; };
      for (const el of menu.children) {
        if (el === field) continue;
        if (el.classList.contains('menu-header')) { close(); header = el; shown = 0; continue; }
        if (el.classList.contains('menu-item')) {
          const hit = !q || el.textContent.toLowerCase().includes(q) || el.classList.contains('accent');
          el.hidden = !hit;
          if (hit) shown++;
        }
      }
      close();
    });
    field.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') closeMenu();
      if (e.key === 'Enter') { const first = [...menu.querySelectorAll('.menu-item')].find((b) => !b.hidden && !b.disabled); if (first) first.click(); }
    });
    menu.append(field);
    if (!opts.choices) setTimeout(() => field.focus(), 0);
  }
  build(items, menu);
  (opts.choices && anchor.closest('.modal, .mic-pop') || document.body).append(menu);
  let below = null;
  // (the anchor's place when the menu opened: a bar may redraw itself while the menu is open)
  // (a button in a floating bar: the menu clears the whole bar, not only the button)
  let ar = anchor && anchor.getBoundingClientRect();
  const bar = anchor && anchor.closest('.text-bar, .sel-toolbar, .tool-options');
  if (bar) { const b = bar.getBoundingClientRect(); ar = { left: ar.left, right: ar.right, top: Math.min(ar.top, b.top), bottom: Math.max(ar.bottom, b.bottom) }; }
  if (anchor) {
    const r = ar;
    x = r.left;
    // below the anchor when there is room (never over the bar it came from), else above it
    below = window.innerHeight - r.bottom - 12 >= Math.min(240, menu.scrollHeight) || window.innerHeight - r.bottom > r.top;
    y = below ? r.bottom + 6 : r.top - 6;
  }
  // Keep the menu inside the window – also when content is added after this
  // call (custom menus), hence the ResizeObserver.
  const place = () => {
    if (anchor) {
      const r = ar;
      const available = below ? window.innerHeight - r.bottom - 14 : r.top - 14;
      menu.style.maxHeight = Math.min(available, opts.maxHeight ?? Infinity) + 'px';
    } else menu.style.maxHeight = window.innerHeight - 16 + 'px';
    const mr = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - mr.width - 8)) + 'px';
    menu.style.top = (below === false ? Math.max(8, y - mr.height) : Math.max(8, Math.min(y, window.innerHeight - Math.min(mr.height, window.innerHeight - 16) - 8))) + 'px';
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(menu);
  menu.addEventListener('menuclose', () => observer.disconnect(), { once: true });
  if (opts.keepAnchor) menu.anchor = anchor;
  openMenu = menu;
  openMenuAnchor = anchor;
  return menu;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pointerdown', (e) => {
    if (openMenu && !openMenu.contains(e.target) && !openMenu.anchor?.contains(e.target)) closeMenu();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (openMenu?.choiceKey && openMenu.choiceKey(e)) return;
    if (e.key === 'Escape') closeMenu();
  }, true);
  window.addEventListener('blur', closeMenu);
}

// A menu of choices opened from a button: arrows, Enter, Escape, typing a name.
export function choiceMenu(button, items_, { dark, search, initialKey } = {}) {
  const menu = showMenu(items_, 0, 0, button, { dark, choices: true, keepAnchor: true, search });
  menu.setAttribute('aria-label', button.getAttribute('aria-label'));
  button.setAttribute('aria-expanded', 'true');
  const origin = button.getBoundingClientRect();
  const scroll = (e) => {
    if (e.target instanceof Element && e.target.contains(button)) {
      const now = button.getBoundingClientRect();
      if (now.top === origin.top && now.left === origin.left) return;
      if (menu.contains(document.activeElement)) button.focus({ preventScroll: true });
      closeMenu();
    }
  };
  window.addEventListener('scroll', scroll, true);
  menu.addEventListener('menuclose', () => {
    button.setAttribute('aria-expanded', 'false');
    window.removeEventListener('scroll', scroll, true);
  }, { once: true });
  const field = menu.querySelector('.menu-search');
  const items = () => [...menu.querySelectorAll('.menu-item:not([hidden])')];
  const focus = (el) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    const bounds = menu.getBoundingClientRect(), item = el.getBoundingClientRect();
    menu.scrollTop += Math.min(0, item.top - bounds.top) + Math.max(0, item.bottom - bounds.bottom);
  };
  const current = items().find((el) => el.classList.contains('checked'));
  focus(field || current || items()[0]);
  let prefix = '', lastKey = 0;
  const type = (key) => {
    const now = Date.now();
    prefix = (now - lastKey < 600 ? prefix : '') + key.toLocaleLowerCase();
    lastKey = now;
    const match = items().find((el) => el.textContent.trim().toLocaleLowerCase().startsWith(prefix));
    if (match) focus(match);
  };
  if (initialKey?.length === 1) type(initialKey);
  menu.choiceKey = (e) => {
    const active = document.activeElement;
    if (!menu.isConnected || (e.key !== 'Escape' && !menu.contains(active) && active !== button)) return false;
    if (e.key === 'Tab') {
      button.focus({ preventScroll: true });
      closeMenu();
      return false;
    }
    if (e.key === 'Escape') {
      button.focus({ preventScroll: true });
      closeMenu();
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      if (active === field && ['Home', 'End'].includes(e.key)) return false;
      const list = items(), i = list.indexOf(active);
      const next = e.key === 'Home' ? list[0] : e.key === 'End' ? list.at(-1)
        : e.key === 'ArrowDown' ? list[i + 1] || list[0] : list[i - 1] || list.at(-1);
      focus(next);
    } else if (e.key === 'Enter' || (e.key === ' ' && active !== field)) {
      (active.closest('.menu-item') || items()[0])?.click();
    } else if (active !== field && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
      type(e.key);
    } else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  return menu;
}

let dropdownId = 0;
// Settings choices share the app menu. Values are independent of translated labels.
export function dropdown(label, options, value, onChange, { search, literal = (v, name) => v === name } = {}) {
  const caption = h('span', { class: 'dropdown-label', id: `dropdown-value-${++dropdownId}` });
  const button = h('button', { type: 'button', class: 'rec-select app-dropdown', 'aria-label': label,
    'aria-describedby': caption.id, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
  }, caption, h('span', { html: icon('chevronDown', 15) }));
  let menu;
  button.setOptions = (items, selected) => {
    if (menu?.isConnected) closeMenu();
    options = items;
    const choices = options.filter(Array.isArray);
    value = choices.find(([v]) => v === selected)?.[0] ?? choices[0]?.[0];
    const name = choices.find(([v]) => v === value)?.[1];
    button.disabled = !choices.length;
    caption.classList.toggle('no-i18n', !!name && literal(value, name));
    caption.textContent = name || '';
  };
  button.setOptions(options, value);

  const open = (initialKey) => {
    const choices = options.filter(Array.isArray);
    if (!choices.length || menu?.isConnected) return;
    menu = choiceMenu(button, options.map((it) => (Array.isArray(it)
      ? { value: it[0], label: it[1], literal: literal(it[0], it[1]), checked: it[0] === value,
        onClick: () => { if (it[0] !== value) { button.setOptions(options, it[0]); onChange(it[0]); } } }
      : it)), { dark: true, search: search || (choices.length > 10 ? 'Search options' : ''), initialKey });
  };
  button.addEventListener('click', () => { if (menu?.isConnected) closeMenu(); else open(); });
  button.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp' ||
        (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey)) {
      e.preventDefault();
      open(e.key === ' ' ? undefined : e.key);
    }
  });
  return button;
}

// ---------- modal dialogs ----------
let openModals = 0, modalIds = 0;
// keys: Esc closes, Enter presses the main button, a click beside it closes (off: only its buttons close it)
// focus: 'primary' puts the focus on the main button (otherwise the first field, or the dialog)
export function modal({ title, body, actions, onClose, width, keys = true, focus }) {
  const backdrop = h('div', { class: 'modal-backdrop', dataset: keys ? null : { noEscape: '1' } });
  const titleId = `modal-title-${++modalIds}`;
  const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1', style: width ? { width: width + 'px' } : null });
  const footer = h('div', { class: 'modal-actions' });
  // the floating reader steps behind StudyNotes while a dialog is open (main window only)
  const yieldReader = (on) => { if (!document.body.classList.contains('sub') && window.api && window.api.readerYield) { openModals += on ? 1 : -1; window.api.readerYield(openModals > 0).catch(() => {}); } };
  const close = (value) => {
    if (openMenu && box.contains(openMenu)) closeMenu();
    backdrop.remove();
    document.removeEventListener('keydown', onKey, true);
    yieldReader(false);
    onClose && onClose(value);
  };
  yieldReader(true);
  for (const a of actions || []) {
    footer.append(h('button', { class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}`, onclick: () => {
      if (a.value) {
        const v = a.value();
        if (v === false) return; // validation failed: keep the dialog open
        close(v);
      } else close(a.result); // e.g. Cancel (result: false) closes
    } }, a.label));
  }
  const onKey = (e) => {
    // only the dialog in front (a second one may be open behind it)
    const all = document.querySelectorAll('.modal-backdrop');
    if (all[all.length - 1] !== backdrop) return;
    if (e.key === 'Tab') { // the focus stays inside the dialog
      const f = [...box.querySelectorAll('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) { e.preventDefault(); return; }
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
      return;
    }
    if (!keys) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(null); }
    if (e.key === 'Enter' && !e.target.closest?.('button, textarea, [tabindex="0"]')) {
      const primary = footer.querySelector('.btn-primary');
      if (primary) { e.preventDefault(); e.stopPropagation(); primary.click(); }
    }
  };
  document.addEventListener('keydown', onKey, true);
  box.append(h('div', { class: 'modal-title', id: titleId }, title), h('div', { class: 'modal-body' }, body), footer);
  backdrop.append(box);
  backdrop.addEventListener('pointerdown', (e) => { if (keys && e.target === backdrop) close(null); });
  document.body.append(backdrop);
  const first = focus === 'primary' ? footer.querySelector('.btn-primary') : box.querySelector('input, select, textarea');
  setTimeout(() => {
    if (!backdrop.isConnected) return;
    if (first) { first.focus(); if (first.select) first.select(); } else if (!box.contains(document.activeElement)) box.focus({ preventScroll: true });
  }, 0);
  return { close, box };
}

export function promptDialog(title, value = '', { label, okLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { class: 'input', type: 'text', value });
    modal({
      title,
      body: h('label', { class: 'field' }, label ? h('span', {}, label) : null, input),
      actions: [
        { label: 'Cancel', result: null },
        { label: okLabel, primary: true, value: () => input.value.trim() || false },
      ],
      onClose: resolve,
    });
  });
}

export function confirmDialog(title, text, { okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    modal({
      title,
      body: h('p', { class: 'modal-text' }, text),
      actions: [
        { label: cancelLabel, result: false },
        { label: okLabel, primary: true, danger, result: true },
      ],
      onClose: (v) => resolve(!!v),
    });
  });
}

// ---------- toasts ----------
let toastHost;
// (key: a value that changes quickly – a size while turning the wheel – is
// shown in one message whose text changes, not as a pile of messages)
const keyed = new Map();
export function toast(message, { error = false, timeout = 3200, action, key } = {}) {
  if (!toastHost) { toastHost = h('div', { class: 'toast-host' }); document.body.append(toastHost); }
  const leave = (t) => (timeout > 0 && Number.isFinite(timeout))
    ? setTimeout(() => { t.classList.add('out'); if (key && keyed.get(key) === t) keyed.delete(key); setTimeout(() => t.remove(), 300); }, timeout)
    : null;
  const old = key && keyed.get(key);
  if (old && old.isConnected && !old.classList.contains('out')) {
    old.firstChild.textContent = message;
    clearTimeout(old._leave);
    old._leave = leave(old);
    return old;
  }
  const t = h('div', { class: `toast${error ? ' error' : ''}` }, h('span', {}, message));
  if (action) t.append(h('button', { class: 'toast-action', onclick: () => { action.onClick(); t.remove(); } }, action.label));
  toastHost.append(t);
  if (key) keyed.set(key, t);
  t._leave = leave(t);
  return t;
}

/** The message of an error from an IPC call, without Electron's "Error invoking remote method '…': " prefix. */
export function errorText(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export function formatDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

export { encodeRel } from '../shared/lib-url.js';

// maxWait: run at the latest this long after the first call, even if calls
// keep coming (e.g. saving while someone writes without pausing).
export function debounce(fn, ms, maxWait = 0) {
  let t = null, first = 0, inFlight = null;
  const run = (...a) => {
    clearTimeout(t); t = null; first = 0;
    const res = fn(...a);
    if (res && typeof res.then === 'function') {
      const p = Promise.resolve(res);
      inFlight = p;
      const clear = () => { if (inFlight === p) inFlight = null; };
      p.then(clear, clear);
    }
    return res;
  };
  const d = (...a) => {
    clearTimeout(t);
    const now = Date.now();
    if (!first) first = now;
    const wait = maxWait ? Math.max(0, Math.min(ms, first + maxWait - now)) : ms;
    t = setTimeout(() => run(...a), wait);
  };
  d.cancel = () => { clearTimeout(t); t = null; first = 0; };
  d.isPending = () => t !== null;
  d.inFlight = () => inFlight;
  d.flush = (...a) => run(...a);
  return d;
}

// "1-5, 8, 11-13" -> [1,2,3,4,5,8,11,12,13] (null if invalid)
export function parseRange(v, max) {
  const out = [];
  for (const part of String(v).split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = +m[1], b = m[2] ? +m[2] : a;
    for (let k = Math.min(a, b); k <= Math.max(a, b); k++) if (k >= 1 && k <= max && !out.includes(k)) out.push(k);
  }
  return out;
}

// ---------- keys sent by a tablet's buttons ----------
// A tablet driver may send "Ctrl+Z" as a key that the keyboard layout turns
// into something else (German: Ctrl+Y). Settings → "Tablet buttons" learns
// exactly what arrives and maps it to Undo / Redo.
export function keySignature(e) {
  return { key: e.key, code: e.code, keyCode: e.keyCode, ctrl: !!(e.ctrlKey || e.metaKey), shift: !!e.shiftKey, alt: !!e.altKey };
}
// Same button = same key position / Windows key code and modifiers; the
// letter itself changes with the layout and Caps Lock, so it isn't compared.
export function sameKey(e, k) {
  if (!k || !!(e.ctrlKey || e.metaKey) !== k.ctrl || !!e.shiftKey !== k.shift || !!e.altKey !== k.alt) return false;
  if (k.code || e.code) return e.code === k.code && (!k.keyCode || !e.keyCode || e.keyCode === k.keyCode);
  return !!k.keyCode && e.keyCode === k.keyCode;
}
export function describeKey(k) {
  if (!k) return 'not set';
  const name = k.key && k.key.length === 1 ? k.key.toUpperCase() : (k.key || k.code);
  return [k.ctrl && 'Ctrl', k.alt && 'Alt', k.shift && 'Shift', name].filter(Boolean).join('+');
}

/**
 * A bar wider than `max` px: its last parts move into a "⋯" pop-up under it
 * (the parts keep their handlers). Called again after a resize it starts over.
 */
export function fitBar(bar, max) {
  const anchor = bar.contains(openMenuAnchor) ? openMenuAnchor : null;
  const old = bar.querySelector(':scope > .bar-more');
  if (old) { for (const c of [...old._pop.children]) bar.insertBefore(c, old); old._pop.remove(); old.remove(); }
  if (anchor && !anchor.isConnected) closeMenu();
  if (!max || bar.scrollWidth <= max + 1) return;
  const pop = h('div', { class: 'bar-more-pop' });
  const more = h('button', { class: 'icon-btn sm bar-more', title: 'More', 'aria-label': 'More tools', 'aria-expanded': 'false', html: icon('more', 18) });
  more._pop = pop;
  more.addEventListener('pointerdown', (e) => e.stopPropagation());
  more.addEventListener('click', (e) => { e.stopPropagation(); const on = !pop.classList.contains('open'); pop.classList.toggle('open', on); more.setAttribute('aria-expanded', String(on)); });
  pop.addEventListener('pointerdown', (e) => e.stopPropagation());
  bar.append(more);
  const kids = () => [...bar.children].filter((c) => c !== more && c !== pop);
  while (bar.scrollWidth > max + 1 && kids().length > 1) pop.prepend(kids().pop());
  // no separator at the end of the bar or at the start of the pop-up
  while (kids().length && /(^|\s)(sep|opt-sep|mini-sep)(\s|$)/.test(kids().pop().className)) pop.prepend(kids().pop());
  while (pop.firstChild && /(^|\s)(sep|opt-sep|mini-sep)(\s|$)/.test(pop.firstChild.className)) pop.firstChild.remove();
  bar.append(pop);
  if (anchor && !anchor.checkVisibility({ visibilityProperty: true })) closeMenu();
}
