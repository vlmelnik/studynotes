// Floating dark text bar (GoodNotes style) shown under the text box that is
// being edited, or under selected text boxes. Every button goes through
// editor.applyTextStyle(), which styles the selected words, the whole box
// being edited, or all selected boxes.
import { h, showMenu, closeMenu, closeMenuIn, isMenuOpen } from './ui.js';
import { icon } from './icons.js';
import { FONTS, DEFAULT_FONT, fontCss, hasCyrillic, orderFontsForText } from '../shared/fonts.js';
import { addFonts } from './user-fonts.js';
import { boxStyle, BOX_PRESETS } from '../shared/textbox.js';
import { extensions } from './extensions.js';
import { sanitizeHtml } from './editor-objects.js';
import { richToPlain } from '../shared/richtext.js';

export const TEXT_SIZES = [8, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 40, 48, 60, 72, 96];

// The font list: search, groups, every font in its own face, a tick on the current one.
// When `text` contains Cyrillic, Cyrillic-capable fonts appear first in their usual
// order and `cyr: false` fonts follow a separator (still selectable).
const FONT_GROUPS = [['sans', 'Sans'], ['serif', 'Serif'], ['hand', 'Handwriting'], ['mono', 'Monospace'], ['other', 'Other'], ['user', 'My fonts']];
export function fontMenu(anchor, current, pick, text = '') {
  const ordered = orderFontsForText(text);
  const cyrFirst = hasCyrillic(text);
  const mainIds = cyrFirst ? ordered.filter((id) => FONTS[id].cyr !== false) : ordered;
  const noCyrIds = cyrFirst ? ordered.filter((id) => FONTS[id].cyr === false) : [];
  const itemOf = (id) => ({
    label: FONTS[id].label, value: id, checked: id === current,
    labelStyle: { fontFamily: fontCss(id) }, onClick: () => pick(id),
  });
  const items = [];
  for (const [kind, title] of FONT_GROUPS) {
    const list = mainIds.filter((id) => (FONT_GROUPS.some(([k]) => k === FONTS[id].kind) ? FONTS[id].kind : 'other') === kind);
    if (!list.length) continue;
    items.push({ header: title }, ...list.map(itemOf));
  }
  if (noCyrIds.length) {
    items.push('sep', { header: 'No Cyrillic' }, ...noCyrIds.map(itemOf));
  }
  items.push('sep',
    { label: '+ Add a font…', accent: true, onClick: () => addFonts().then((id) => { if (id) pick(id); }).catch(() => {}) },
    { label: 'Open the fonts folder', accent: true, onClick: () => window.api.openFontsFolder() });
  const m = showMenu(items, 0, 0, anchor, { search: 'Search fonts' });
  m.classList.add('font-menu');
  m.addEventListener('mousedown', (e) => { if (!e.target.closest('.menu-search')) e.preventDefault(); }); // keep the text selection
  return m;
}

// A common-size menu plus a field for typing or scrolling to a custom size.
export function sizeControl(value, apply, cls = 'tb-size', { list = TEXT_SIZES, min = 4, max = 400, title = 'Text size – type any number', unit = '' } = {}) {
  const round = (n) => Math.round(n * 10) / 10;
  const input = h('input', { class: cls, type: 'number', min, max, step: min < 1 ? '0.1' : '1', value: String(round(value)), title, 'aria-label': title });
  const stepButton = (dir, label) => h('button', {
    type: 'button', 'aria-label': label, title: label,
    onmousedown: (e) => e.preventDefault(),
    onclick: (e) => { e.stopPropagation(); stepSize(dir); },
  }, h('span', { class: 'size-step-glyph', 'aria-hidden': 'true' }));
  const ctl = h('div', { class: 'size-ctl' }, input,
    h('span', { class: 'size-chevron', html: icon('chevronDown', 14) }),
    h('span', { class: 'size-steppers' }, stepButton(1, 'Increase size'), stepButton(-1, 'Decrease size')));
  let menu, leaveTimer;
  let hovered = false;
  const dismiss = () => { if (menu?.isConnected) closeMenu(); };
  const keepOpen = () => clearTimeout(leaveTimer);
  const leave = () => { keepOpen(); leaveTimer = setTimeout(dismiss, 260); };
  const pick = (n) => {
    dismiss();
    value = round(n);
    input.value = String(value);
    apply(value);
  };
  const open = () => {
    keepOpen();
    if (menu?.isConnected) return;
    menu = showMenu(list.map((s) => ({ label: String(s) + unit, checked: Math.abs(s - value) < 0.01, onClick: () => pick(s) })),
      0, 0, ctl, { dark: true, keepAnchor: true, maxHeight: 320, showCheckmark: false });
    menu.classList.add('size-list');
    menu.addEventListener('mousedown', (e) => e.preventDefault());
    menu.addEventListener('pointerenter', keepOpen);
    menu.addEventListener('pointerleave', leave);
    menu.addEventListener('menuclose', keepOpen, { once: true });
  };
  const commit = () => {
    const n = parseFloat(input.value);
    if (n >= min && n <= max && round(n) !== round(value)) pick(n);
    else input.value = String(round(value));
  };
  input.addEventListener('change', commit);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); dismiss(); commit(); input.blur(); }
    if (e.key === 'Escape') { input.value = String(round(value)); input.blur(); }
  });
  input.addEventListener('focus', open);
  input.addEventListener('blur', dismiss);
  ctl.addEventListener('click', open);
  ctl.addEventListener('pointerenter', keepOpen);
  // Rebuilding the bar can put a new field under a stationary pointer.
  ctl.addEventListener('pointermove', (e) => {
    if (hovered || e.altKey) return;
    hovered = true;
    if (!e.buttons && !isMenuOpen()) open();
  });
  ctl.addEventListener('pointerleave', () => { hovered = false; leave(); });
  input.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    open();
  });
  const stepSize = (dir) => {
    const cur = parseFloat(input.value) || value;
    const inc = cur < 2 ? 0.1 : cur < 10 ? 0.5 : 1;
    const next = round(Math.min(max, Math.max(min, Math.round((cur + dir * inc) / inc) * inc)));
    if (Math.abs(next - cur) < 0.01) return;
    pick(next);
  };
  // Mouse wheel over the size field: finer steps than the list
  let acc = 0;
  ctl.addEventListener('wheel', (e) => {
    e.preventDefault(); e.stopPropagation();
    acc += e.deltaY;
    if (Math.abs(acc) < 40 && Math.abs(e.deltaY) < 40) return; // touchpads send many small steps
    stepSize(acc < 0 ? 1 : -1);
    acc = 0;
  }, { passive: false });
  return ctl;
}
const ALIGN_NEXT = { left: 'center', center: 'right', right: 'left' };
const ALIGN_ICON = { left: 'alignLeft', center: 'alignCenter', right: 'alignRight' };

// Small preview square of a box style (slash = no box).
function swatch(box) {
  if (!box) return h('span', { class: 'box-prev none' });
  return h('span', { class: 'box-prev', style: { background: box.bg || 'transparent', border: box.bc ? `1.5px solid ${box.bc}` : '1px solid rgba(255,255,255,.25)', borderRadius: Math.min(6, box.br || 0) + 'px' } });
}

export class TextBar {
  constructor(editor) {
    this.editor = editor;
    this.el = h('div', { class: 'text-bar', role: 'toolbar', 'aria-label': 'Text formatting' });
    // Keep the text selection when clicking buttons (inputs still get focus).
    this.el.addEventListener('mousedown', (e) => { if (!e.target.closest('input, select')) e.preventDefault(); });
    this.el.addEventListener('pointerdown', (e) => { e.stopPropagation(); this.pressed = true; });
    this.boxButton = h('button', { title: 'Text box style', 'aria-label': 'Text box style' });
    this.target = null; // { pageId, ids, editing }
    this.raf = 0;
    this.placedKey = null; // which box(es) the bar was last placed for
    // The bar slides after the box while its text grows. After a press on it, it waits
    // where it is until the pointer leaves, a key is typed in the box or the page moves: the
    // next click on the size arrows must still hit them.
    this.pressed = false;
    // (a touch "leaves" right after it lifts: only scrolling, zooming or typing release it then)
    this.el.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') this.release(); });
  }

  mount(host) { host.append(this.el); }

  /** While a box is dragged the bar fades out, and fades in again where the box lands. */
  hold(on) {
    if (on) closeMenuIn(this.el);
    this.el.classList.toggle('held', on);
    if (!on) { this.update(); }
  }

  // Which text box(es) the bar is for right now, or null.
  currentTarget() {
    const ed = this.editor;
    if (ed.textEdit) return { pageId: ed.textEdit.pageId, ids: [ed.textEdit.id], editing: true };
    const sel = ed.tools && ed.tools.sel;
    if (sel && sel.textIds.size && !sel.strokeIds.size && !sel.itemIds.size) return { pageId: sel.pageId, ids: [...sel.textIds], editing: false };
    return null;
  }

  hide() {
    closeMenuIn(this.el);
    this.el.classList.remove('show');
    this.placedKey = null;
    this.pressed = false;
  }

  update() {
    const t = this.currentTarget();
    const previous = this.target;
    this.target = t;
    if (!t) { this.hide(); return; }
    if (this.customBoxMenu && (previous?.pageId !== t.pageId || previous.editing !== t.editing ||
      previous.ids.length !== t.ids.length || previous.ids.some((id, i) => id !== t.ids[i]))) closeMenuIn(this.el);
    const texts = this.editor.pageData(t.pageId).texts.filter((x) => t.ids.includes(x.id));
    if (!texts.length) { this.hide(); return; }
    this.render(texts, t);
    this.el.classList.add('show');
    this.position();
  }

  // Values shown in the bar: the selected words' style while editing, else the box's.
  displayed(t) {
    const out = { fs: t.fs, ff: t.ff || DEFAULT_FONT, c: t.c, b: !!t.b, i: !!t.i, u: !!t.u, al: t.al || 'left', box: boxStyle(t), fx: t.fx > 0 };
    if (!this.target || !this.target.editing) return out;
    const s = window.getSelection();
    if (!s.rangeCount) return out;
    let node = s.getRangeAt(0).startContainer;
    if (node.nodeType === 3) node = node.parentElement;
    const box = node && node.closest('.textbox');
    if (!box) return out;
    const span = node.closest('span[data-fs], span[data-ff], span[data-c]');
    if (span && box.contains(span)) {
      if (span.dataset.fs) out.fs = +span.dataset.fs;
      if (span.dataset.ff) out.ff = span.dataset.ff;
      if (span.dataset.c) out.c = span.dataset.c;
    }
    out.b = document.queryCommandState('bold');
    out.i = document.queryCommandState('italic');
    out.u = document.queryCommandState('underline');
    return out;
  }

  render(boxes, target) {
    const ed = this.editor;
    const [t] = boxes;
    const v = this.displayed(t);
    const level = ed.currentHeading(target, boxes);
    const listOn = ed.currentList(target, boxes, 'bullet');
    const numOn = ed.currentList(target, boxes, 'number');
    const apply = (change) => ed.applyTextStyle(change); // (redraws this bar)
    const btn = (ic, title, fn, active = false, cls = '') => h('button', {
      class: `tb-btn${active ? ' active' : ''} ${cls}`, title, 'aria-label': title,
      html: typeof ic === 'string' && ic.startsWith('<') ? ic : icon(ic, 20), onclick: fn,
    });
    const sep = () => h('span', { class: 'tb-sep2' });

    const colorBtn = h('button', {
      class: 'tb-color', title: 'Text colour', style: { background: v.c },
      onclick: (e) => this.colorMenu(e.currentTarget, (c) => apply({ color: c })),
    });
    const size = sizeControl(v.fs, (n) => apply({ size: n }));
    const font = h('button', {
      class: 'tb-font', title: 'Font', style: { fontFamily: fontCss(v.ff) },
      onclick: (e) => this.fontMenu(e.currentTarget, v.ff, (ff) => apply({ ff })),
    }, (FONTS[v.ff] || FONTS[DEFAULT_FONT]).label);

    // The Custom box menu applies several changes in a row from the same anchor.
    closeMenuIn(this.el, this.customBoxMenu?.menu);
    this.boxButton.className = 'tb-btn tb-box' + (v.box ? ' active' : '');
    this.boxButton.onclick = () => this.boxMenu(this.boxButton, v.box, (box) => apply({ box }));
    this.boxButton.replaceChildren(swatch(v.box));
    this.el.replaceChildren(
      colorBtn,
      size,
      font,
      btn('<b>B</b>', 'Bold (Ctrl+B)', () => apply({ b: !v.b }), v.b, 'fmt'),
      btn('<i>I</i>', 'Italic (Ctrl+I)', () => apply({ i: !v.i }), v.i, 'fmt'),
      btn('<u>U</u>', 'Underline (Ctrl+U)', () => apply({ u: !v.u }), v.u, 'fmt'),
      ...[1, 2, 3].map((n) => h('button', {
        class: 'tb-btn heading-btn' + (level === n ? ' active' : ''), title: `Heading ${n}`,
        'aria-label': `Heading ${n}`, 'aria-pressed': String(level === n),
        disabled: boxes.some((box) => box.contents),
        onclick: () => { ed.applyHeading(target, level === n ? 0 : n); this.update(); },
      }, `H${n}`)),
      btn(ALIGN_ICON[v.al], `Alignment: ${v.al}`, () => apply({ al: ALIGN_NEXT[v.al] })),
      btn('list', 'Bullet list', () => apply({ list: listOn ? false : 'bullet' }), listOn),
      btn('listNum', 'Numbered list', () => apply({ list: numOn ? false : 'number' }), numOn),
      btn('formatPaint', 'Format painter: copy this style, then select other text', () => {
        ed.formatPainter = { ff: v.ff, size: v.fs, color: v.c, b: !!v.b, i: !!v.i, u: !!v.u };
        ed.el.classList.add('painting');
        ed.toast('Now select the text that should get this style');
      }, !!ed.formatPainter),
      btn('matchDoc', v.fx ? 'Matched to the document (soft like the scan) – click for sharp text' : 'Match the document: make the text as soft as the scan around it', () => apply({ fx: !v.fx }), v.fx),
      this.boxButton,
      sep(),
      // several boxes selected (e.g. recognised lines): make them one
      ...(this.target && this.target.ids.length > 1 ? [btn('combine', 'Combine into one text box', () => this.boxAction('combine'), false, 'combine')] : []),
      btn('cut', 'Cut', () => this.boxAction('cut')),
      btn('duplicate', 'Duplicate', () => this.boxAction('duplicate')),
      btn('trash', 'Delete', () => this.boxAction('delete'), false, 'danger'),
      btn('more', 'More', (e) => this.moreMenu(e.currentTarget)),
    );
    this.customBoxMenu?.refresh(v.box);
  }

  // Under the box; above it when there is no room below.
  position() {
    const t = this.target;
    if (!t) return;
    const v = this.editor.viewer.viewById(t.pageId);
    const host = this.el.parentElement;
    if (!v || !host) { this.hide(); return; }
    const key = t.pageId + ':' + t.ids.join(',');
    if (this.pressed && key === this.placedKey) return;
    let r = null;
    for (const id of t.ids) {
      const wrap = v.el.querySelector(`.textbox-wrap[data-id="${id}"]`);
      if (!wrap) continue;
      const b = wrap.getBoundingClientRect();
      r = r ? { left: Math.min(r.left, b.left), top: Math.min(r.top, b.top), right: Math.max(r.right, b.right), bottom: Math.max(r.bottom, b.bottom) } : { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    }
    if (!r) { this.hide(); return; }
    const hr = host.getBoundingClientRect();
    const bw = this.el.offsetWidth, bh = this.el.offsetHeight;
    let x = (r.left + r.right) / 2 - hr.left - bw / 2;
    // The selection has its own padding and can extend beyond the text
    // element. Position below the actual handle, including at fractional zoom.
    const rotate = v.overlay.querySelector('.sel-rotate')?.getBoundingClientRect();
    let y = Math.max(r.bottom + 42, (rotate?.bottom ?? r.bottom) + 4) - hr.top;
    if (y + bh > hr.height - 8) y = r.top - hr.top - bh - 14;
    x = Math.max(8, Math.min(x, hr.width - bw - 8));
    y = Math.max(8, Math.min(y, hr.height - bh - 8));
    this.el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    this.placedKey = key;
  }

  // The pointer left the bar, or the box / page changed under it: it may move again.
  release() {
    this.pressed = false;
    this.schedulePosition();
  }

  schedulePosition() {
    if (this.raf || !this.target) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.position(); });
  }

  colorMenu(anchor, pick) {
    const ed = this.editor;
    const colors = [...new Set([...(ed.settings.recentColors || []), ...ed.palette])].slice(0, 24);
    const m = showMenu([], 0, 0, anchor);
    m.classList.add('dark-menu');
    const grid = h('div', { class: 'color-grid' },
      ...colors.map((c) => h('button', { class: 'swatch', style: { background: c }, title: c, onclick: () => { closeMenu(); ed.rememberColor(c); pick(c); } })),
      h('label', { class: 'swatch custom', title: 'Any colour' },
        h('input', { type: 'color', onchange: (e) => { closeMenu(); ed.rememberColor(e.target.value); pick(e.target.value); } })),
      h('button', { class: 'swatch pick', title: 'Take a colour from the page (I)', html: icon('eyedropper', 16),
        onclick: () => { closeMenu(); ed.startPicking({ apply: pick }); } }));
    m.append(grid);
  }

  // "Text box style": presets, or any fill / border / corners.
  boxMenu(anchor, current, pick) {
    const m = showMenu([], 0, 0, anchor);
    m.classList.add('dark-menu', 'box-menu');
    const same = (a, b) => (!a && !b) || (a && b && (a.bg || null) === (b.bg || null) && (a.bc || null) === (b.bc || null) && (a.br || 0) === (b.br || 0));
    const body = h('div', { class: 'box-body' });
    const tabs = h('div', { class: 'box-tabs' });
    const customMenu = { menu: m, refresh(box) {
      if (same(current, box)) return;
      current = box;
      show('custom');
    } };
    const show = (which) => {
      this.customBoxMenu = which === 'custom' ? customMenu : null;
      tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tab === which));
      body.replaceChildren(which === 'presets' ? presets() : custom());
    };
    const presets = () => h('div', { class: 'box-grid' }, ...BOX_PRESETS.map((p) => h('button', {
      class: 'box-swatch' + (same(p, current) ? ' on' : ''), title: p ? 'Box style' : 'No box',
      onclick: () => { closeMenu(); pick(p); },
    }, swatch(p))));
    const custom = () => {
      const cur = { bg: current && current.bg || null, bc: current && current.bc || null, br: current ? current.br || 0 : 6 };
      const colors = ['#ffffff', '#fff6c8', '#ffff5c', '#b4ff52', '#ffd9cf', '#eef4ff', '#f25a5a', '#3c4150', '#4a5a85', '#1c1c1e'];
      const row = (label, key) => h('div', { class: 'box-row' }, h('span', { class: 'box-label' }, label),
        h('button', { class: 'box-dot none' + (!cur[key] ? ' on' : ''), title: 'None', onclick: () => { cur[key] = null; done(); } }),
        ...colors.map((c) => h('button', { class: 'box-dot' + (cur[key] === c ? ' on' : ''), style: { background: c }, title: c, onclick: () => { cur[key] = c; done(); } })),
        h('label', { class: 'box-dot custom', title: 'Any colour' }, h('input', { type: 'color', value: cur[key] || '#ffffff', onchange: (e) => { cur[key] = e.target.value; done(); } })));
      const corners = h('div', { class: 'box-row' }, h('span', { class: 'box-label' }, 'Corners'),
        ...[['Square', 0], ['Round', 6], ['Extra round', 14]].map(([l, r]) => h('button', { class: 'box-chip' + (cur.br === r ? ' on' : ''), onclick: () => { cur.br = r; done(); } }, l)));
      const done = () => pick(cur.bg || cur.bc ? { ...cur } : null);
      return h('div', {}, row('Fill', 'bg'), row('Border', 'bc'), corners);
    };
    tabs.append(
      h('button', { dataset: { tab: 'presets' }, onclick: () => show('presets') }, 'Presets'),
      h('button', { dataset: { tab: 'custom' }, onclick: () => show('custom') }, 'Custom'));
    m.append(h('div', { class: 'box-title' }, 'Text box style'), tabs, body);
    m.addEventListener('menuclose', () => { this.customBoxMenu = null; });
    show('presets');
  }

  // Text being styled: selected run while editing, else the active/selected box(es)
  // or table(s), else the page/notebook text for a new empty box.
  contextText() {
    const ed = this.editor;
    const t = this.currentTarget();
    if (t && t.editing) {
      const view = ed.viewer && ed.viewer.viewById(t.pageId);
      const el = view && view.el.querySelector(`.textbox[data-id="${t.ids[0]}"]`);
      const sel = window.getSelection();
      if (el && sel && sel.rangeCount && !sel.isCollapsed && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        const s = sel.toString().trim();
        if (s) return s;
      }
      if (el) {
        const s = (el.textContent || '').trim();
        if (s) return s;
      }
    }
    if (t) {
      const texts = ed.pageData(t.pageId).texts.filter((x) => t.ids.includes(x.id));
      const s = texts.map((x) => x.text || richToPlain(x.html || '')).join(' ').trim();
      if (s) return s;
    }
    if (ed.tools && ed.tools.sel) {
      const { texts, tables } = ed.tools.selectedObjects();
      const s = [
        ...texts.map((x) => x.text || richToPlain(x.html || '')),
        ...tables.flatMap((tb) => (tb.cells || []).flat().map((c) => (c && (c.t || richToPlain(c.h || ''))) || '')),
      ].join(' ').trim();
      if (s) return s;
    }
    return ed.notebookSampleText ? ed.notebookSampleText() : '';
  }

  fontMenu(anchor, current, pick, text) { fontMenu(anchor, current, pick, text !== undefined ? text : this.contextText()); }

  moreMenu(anchor) {
    const ed = this.editor;
    showMenu([
      { label: 'Copy', icon: 'copy', onClick: () => this.boxAction('copy') },
      { label: 'Bring to front', icon: 'front', onClick: () => this.boxAction('front') },
      { label: 'Send to back', icon: 'back', onClick: () => this.boxAction('back') },
      'sep',
      { label: 'Paste formatting as plain text', icon: 'text', checked: !ed.settings.pasteFormatting, onClick: () => { ed.settings.pasteFormatting = !ed.settings.pasteFormatting; ed.app.saveSettings(); } },
      ...this.extensionItems(),
    ], 0, 0, anchor);
  }

  // Menu items of extensions for one text box (docs/EXTENSIONS.md, 'textbox-more').
  extensionItems() {
    const ed = this.editor;
    const t = this.target;
    if (!t || t.ids.length !== 1) return [];
    const { pageId } = t;
    const id = t.ids[0];
    const box = ed.pageData(pageId).texts.find((x) => x.id === id);
    if (!box) return [];
    const ctx = Object.freeze({
      textbox: Object.freeze({
        text: box.text || '',
        html: box.html || '',
        setHtml(html) {
          if (t.editing) ed.finishEditing(true);
          const before = ed.pageData(pageId);
          const clean = sanitizeHtml(String(html));
          ed.commit(pageId, before, { ...before, texts: before.texts.map((x) => (x.id === id ? { ...x, html: clean, text: richToPlain(clean) } : x)) });
        },
      }),
    });
    const items = extensions.menuItems('textbox-more', ctx);
    return items.length ? ['sep', ...items] : [];
  }

  // Box-level actions work the same whether the box is being edited or selected.
  boxAction(what) {
    const ed = this.editor;
    const t = this.target;
    if (!t) return;
    if (t.editing) {
      ed.finishEditing(true);
      const index = ed.pages.findIndex((p) => p.id === t.pageId);
      ed.tools.select(index, t.pageId, new Set(), new Set(t.ids), new Set());
    }
    const tools = ed.tools;
    if (!tools.sel) return;
    if (what === 'cut') tools.cut();
    else if (what === 'copy') tools.copy();
    else if (what === 'duplicate') tools.duplicate();
    else if (what === 'delete') tools.deleteSelection();
    else if (what === 'front') tools.order(1);
    else if (what === 'back') tools.order(-1);
    else if (what === 'combine') tools.combineTexts();
    this.update();
  }
}
