// Page thumbnails sidebar and the in-notebook search panel.
import { h, iconButton, debounce } from './ui.js';
import { icon } from './icons.js';
import { t } from './i18n.js';
import { drawStrokes, drawPaper } from './inkrender.js';
import { isCancel } from './pdfdoc.js';
import { searchNotebook, normalize, fold } from '../main/search.js';
import { itemBBox, uid } from './tools.js';
import { buildContents, layoutContents, pageHeadings, pageRanges, pdfGroups } from '../shared/contents.js';
import { FONTS, DEFAULT_FONT } from '../shared/fonts.js';

const THUMB_W = 124;

export class Thumbs {
  constructor(editor) {
    this.editor = editor;
    this.el = h('div', { class: 'sidebar' });
    this.list = h('div', { class: 'thumb-list' });
    this.mode = 'all';
    this.outlines = new Map();
    this.outlineJobs = new Map();
    this.headingsByTexts = new WeakMap();
    this.contents = h('div', { class: 'contents-panel', hidden: true });
    this.contentsTree = h('div', { class: 'contents-tree' });
    const ro = editor.readOnly;
    this.insertContents = h('button', { type: 'button', disabled: ro, onclick: () => this.writeContents() }, 'Insert contents page');
    this.updateContents = h('button', { type: 'button', hidden: true, disabled: ro, onclick: () => this.writeContents(this.editor.pages[this.editor.viewer.currentIndex]) }, 'Update contents page');
    const addPdf = !editor.isExternal && h('button', { type: 'button', disabled: ro, onclick: () => editor.insertPdfDialog() }, 'Add a PDF…');
    this.contents.append(this.contentsTree, h('div', { class: 'contents-actions' }, this.insertContents, this.updateContents, addPdf));
    this.filter = h('div', { class: 'thumb-filter' },
      ...[['all', 'All pages', 'page'], ['bm', 'Bookmarks', 'bookmark'], ['contents', 'Contents', 'list']].map(([key, label, ic]) =>
        h('button', { type: 'button', class: key === 'all' ? 'active' : '', title: label, 'aria-pressed': String(key === 'all'),
          dataset: { f: key }, onclick: () => this.setFilter(key),
        }, h('span', { html: icon(ic, 16) }), h('span', {}, label))));
    this.emptyBm = h('div', { class: 'thumb-empty' }, 'No bookmarks yet. Right-click a page → Bookmark page.');
    this.el.append(this.filter, this.list, this.contents);
    this.items = [];
    this.pending = new Map(); // pageId -> timer
    this.io = new IntersectionObserver((entries) => {
      for (const en of entries) {
        const item = en.target._item;
        item.visible = en.isIntersecting;
        if (en.isIntersecting && !item.rendered) this.renderThumb(item);
        if (!en.isIntersecting && item.job) { item.job.cancel(); item.job = null; }
      }
    }, { root: this.el, rootMargin: '400px 0px' });
    this.dragFrom = null;
  }

  build() {
    this.io.disconnect();
    for (const it of this.items) { if (it.job) it.job.cancel(); it.canvas.width = it.canvas.height = 0; }
    this.list.replaceChildren();
    if (this.editor.isBoard) { this.items = []; return; }
    this.items = this.editor.pages.map((p, i) => {
      const hh = Math.round((THUMB_W * p.h) / p.w);
      const canvas = h('canvas', { class: 'thumb-canvas', width: '0', height: '0', style: { height: hh + 'px' } });
      const el = h('div', { class: 'thumb', draggable: this.editor.readOnly ? 'false' : 'true', dataset: { index: i } },
        h('div', { class: 'thumb-frame', style: { height: hh + 'px' } }, canvas),
        h('div', { class: 'thumb-num' }, String(i + 1)),
        p.bm ? h('span', { class: 'thumb-bm', title: 'Bookmarked' }) : null);
      const item = { page: p, index: i, el, canvas, rendered: false, visible: false, job: null };
      el._item = item;
      el.addEventListener('click', () => this.editor.viewer.scrollToPage(item.index));
      el.addEventListener('contextmenu', (e) => { e.preventDefault(); this.editor.pageMenu(item.index, e.clientX, e.clientY); });
      el.addEventListener('dragstart', (e) => { this.dragFrom = item.index; e.dataTransfer.effectAllowed = 'move'; el.classList.add('dragging'); });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); this.clearDrop(); });
      el.addEventListener('dragover', (e) => {
        if (this.dragFrom === null) return;
        e.preventDefault();
        const r = el.getBoundingClientRect();
        this.clearDrop();
        el.classList.add(e.clientY < r.top + r.height / 2 ? 'drop-before' : 'drop-after');
      });
      el.addEventListener('drop', (e) => {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        let to = item.index + (e.clientY < r.top + r.height / 2 ? 0 : 1);
        const from = this.dragFrom;
        this.dragFrom = null;
        this.clearDrop();
        if (from === null) return;
        if (to > from) to--;
        this.editor.movePage(from, to);
      });
      this.list.append(el);
      this.io.observe(el);
      return item;
    });
    this.setActive(this.editor.viewer.currentIndex);
    this.applyFilter();
  }

  setFilter(mode) {
    this.mode = mode;
    for (const button of this.filter.querySelectorAll('button')) {
      button.classList.toggle('active', button.dataset.f === mode);
      button.setAttribute('aria-pressed', String(button.dataset.f === mode));
    }
    this.applyFilter();
    this.el.scrollTop = 0;
  }

  applyFilter() {
    this.list.hidden = this.mode === 'contents';
    this.contents.hidden = !this.list.hidden;
    if (this.mode === 'contents') {
      this.renderContents();
      this.loadOutlines();
      return;
    }
    const onlyBm = this.mode === 'bm';
    let shown = 0;
    for (const it of this.items) {
      const show = !onlyBm || !!it.page.bm;
      it.el.style.display = show ? '' : 'none';
      if (show) shown++;
    }
    if (onlyBm && !shown) this.list.append(this.emptyBm); else this.emptyBm.remove();
  }

  async loadOutlines() {
    const ed = this.editor;
    const missing = [...pdfGroups(ed.pages).keys()].filter((src) => !this.outlines.has(src));
    if (!missing.length) return;
    await Promise.all(missing.map((src) => {
      if (!this.outlineJobs.has(src)) {
        const pdf = ed.pdfFor(src);
        const job = Promise.resolve(pdf || ed.pdfLoading.get(src)).then(() => ed.doc.pdfs.get(src)?.outline())
          .then((items) => this.outlines.set(src, items || []), () => this.outlines.set(src, []));
        this.outlineJobs.set(src, job);
      }
      return this.outlineJobs.get(src);
    }));
    if (!ed.destroyed && this.mode === 'contents') this.renderContents();
  }

  entries(pages = this.editor.pages) {
    const ed = this.editor;
    const headingsOf = (id) => {
      const { texts } = ed.pageData(id);
      if (!texts) return [];
      if (!this.headingsByTexts.has(texts)) this.headingsByTexts.set(texts, pageHeadings(texts));
      return this.headingsByTexts.get(texts);
    };
    return buildContents(pages, headingsOf, ed.doc.nb.sources, this.outlines, 'PDF');
  }

  renderContents() {
    clearTimeout(this.contentsTimer);
    const entries = this.entries();
    const signature = JSON.stringify(entries);
    this.setContentsActions(this.editor.viewer.currentIndex, entries.length);
    if (signature === this.contentsSignature) return;
    this.contentsSignature = signature;
    const tree = (nodes) => h('ul', {}, nodes.map((entry) => {
      const label = h('span', { class: 'contents-label' }, entry.title);
      const number = entry.pages ? pageRanges(entry.pages) : entry.number;
      const row = entry.pageId ? h('button', {
        type: 'button', class: 'contents-row no-i18n', title: entry.title, onclick: () => this.editor.goToContents(entry),
      }, label, h('span', { class: 'contents-number' }, number)) : h('div', { class: 'contents-row no-i18n' }, label);
      return h('li', { class: entry.src ? 'contents-source' : '', dataset: { level: entry.level } }, row, entry.items.length ? tree(entry.items) : null);
    }));
    this.contentsTree.replaceChildren(entries.length ? tree(entries) : h('div', { class: 'thumb-empty' }, 'No headings yet.'));
  }

  setContentsActions(index, hasEntries = !!this.contentsTree.querySelector('li')) {
    const ed = this.editor;
    const page = ed.pages[index];
    this.updateContents.hidden = !page || !ed.pageData(page.id).texts.some((box) => box.contents);
    this.insertContents.disabled = ed.readOnly || !hasEntries;
  }

  async writeContents(updatePage) {
    if (this.writingContents) return;
    this.writingContents = true;
    const ed = this.editor;
    try {
      await this.loadOutlines();
      if (ed.destroyed) return;
      ed.finishEditing(true);
      const pages = [...ed.pages];
      const index = updatePage ? pages.findIndex((p) => p.id === updatePage.id) : ed.viewer.currentIndex + 1;
      if (index < 0) return;
      const page = updatePage ? pages[index] : { id: uid(), kind: 'paper', paper: 'blank', pc: 'white', w: 595.28, h: 841.89 };
      if (!updatePage) pages.splice(index, 0, page);
      const entries = this.entries(pages);
      const ctx = document.createElement('canvas').getContext('2d');
      const ff = DEFAULT_FONT;
      const measure = (str, size) => {
        ctx.font = `${size}px "${FONTS[ff].css}"`;
        return ctx.measureText(str).width;
      };
      const { texts, height } = layoutContents(entries, page, t('Contents'), { measure, newId: uid, ff });
      pages[index] = { ...page, h: height };
      const before = updatePage ? ed.pageData(page.id) : null;
      const after = { ...before, strokes: before?.strokes || [], items: before?.items || [],
        texts: [...(before?.texts || []).filter((box) => !box.contents), ...texts] };
      if (ed.commitPlan({ pages, changes: [{ pageId: page.id, before, after }] })) ed.viewer.scrollToPage(index);
    } finally { this.writingContents = false; }
  }

  clearDrop() {
    this.list.querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  }

  setActive(i) {
    const prev = this.list.querySelector('.thumb.active');
    if (prev) prev.classList.remove('active');
    const it = this.items[i];
    if (!it) return;
    it.el.classList.add('active');
    if (this.mode === 'contents') { this.setContentsActions(i); return; }
    if (!this.editor.el.classList.contains('no-sidebar')) {
      const r = it.el.getBoundingClientRect(), sr = this.el.getBoundingClientRect();
      if (r.top < sr.top || r.bottom > sr.bottom) it.el.scrollIntoView({ block: 'nearest' });
    }
  }

  invalidate(pageId, textsChanged = false) {
    if (textsChanged && this.mode === 'contents') {
      clearTimeout(this.contentsTimer);
      this.contentsTimer = setTimeout(() => {
        if (this.mode === 'contents') this.renderContents();
      }, 300);
    }
    if (this.pending.has(pageId)) return;
    this.pending.set(pageId, setTimeout(() => {
      this.pending.delete(pageId);
      const it = this.items.find((x) => x.page.id === pageId);
      if (it && it.visible) this.renderThumb(it);
      else if (it) it.rendered = false;
    }, 600));
  }

  renderThumb(item) {
    item.rendered = true;
    const p = item.page;
    const scale = (THUMB_W * (window.devicePixelRatio || 1)) / p.w;
    const finish = (bg) => {
      const c = item.canvas;
      c.width = Math.round(p.w * scale);
      c.height = Math.round(p.h * scale);
      const ctx = c.getContext('2d');
      if (bg) ctx.drawImage(bg, 0, 0, c.width, c.height);
      else drawPaper(ctx, p, scale);
      const data = this.editor.pageData(p.id);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      for (const it of data.items) {
        const b = itemBBox(it);
        const img = it.type === 'img' && this.editor.loadedImage(it.src);
        if (img) ctx.drawImage(img, b[0], b[1], b[2] - b[0], b[3] - b[1]);
        else { ctx.fillStyle = '#d8dde6'; ctx.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      drawStrokes(ctx, data.strokes, scale, { clear: false });
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      for (const t of data.texts) {
        ctx.fillStyle = t.c;
        ctx.globalAlpha = 0.5;
        ctx.fillRect(t.x, t.y + t.fs * 0.2, Math.min(t.w, (t.text || '').length * t.fs * 0.5), Math.max(1, (t.lines || 1) * t.fs * 1.3 - t.fs * 0.4));
        ctx.globalAlpha = 1;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    };
    if (p.kind !== 'pdf') return finish(null);
    const pdf = this.editor.pdfFor(p.src || 'main');
    if (!pdf) { item.rendered = false; return; }
    if (item.job) item.job.cancel();
    const job = pdf.render(p.pdfPage, scale, 100 + item.index / 1e5, p.rot || 0);
    item.job = job;
    job.promise.then((canvas) => { item.job = null; finish(canvas); canvas.width = canvas.height = 0; }, (err) => {
      item.job = null;
      item.rendered = false;
      if (!isCancel(err)) console.warn(err);
    });
  }

  // A PDF finished loading: render thumbnails that were waiting for it.
  refreshMissing() {
    for (const it of this.items) if (it.visible && !it.rendered) this.renderThumb(it);
  }

  destroy() {
    this.io.disconnect();
    clearTimeout(this.contentsTimer);
    for (const it of this.items) if (it.job) it.job.cancel();
    for (const t of this.pending.values()) clearTimeout(t);
  }
}

export class SearchPanel {
  constructor(editor) {
    this.editor = editor;
    this.input = h('input', { class: 'input', type: 'search', placeholder: 'Search text in this notebook' });
    this.status = h('div', { class: 'search-status' });
    this.results = h('div', { class: 'search-results' });
    // OCR for scanned PDFs: offered when the PDF has no text of its own
    this.ocrBtn = h('button', { class: 'opt-chip ocr-btn', title: 'Recognise the text of scanned pages (German, English, Russian – on this computer) so you can search, select and highlight it; the pages stay as they are', onclick: () => this.editor.runOcr(this.ocrSource || 'main') }, 'Recognize text (OCR)');
    this.ocrBtn.style.display = 'none';
    this.ocrState = null;
    this.el = h('div', { class: 'search-panel' },
      h('div', { class: 'search-head' }, this.input, iconButton('close', 'Close', () => this.close())),
      this.status, this.ocrBtn, this.results);
    this.run = debounce(() => this.search(), 200);
    this.input.addEventListener('input', () => this.run());
    this.input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { const first = this.results.querySelector('.result'); if (first) first.click(); }
      if (e.key === 'Escape') this.close();
    });
    this.indexing = new Map(); // src -> [n, total]
  }

  open() {
    this.editor.el.classList.add('searching');
    this.input.focus();
    this.input.select();
    this.search();
  }

  close() {
    this.editor.el.classList.remove('searching');
    this.editor.viewer.scroller.focus({ preventScroll: true });
  }

  toggle() {
    if (this.editor.el.classList.contains('searching')) this.close(); else this.open();
  }

  indexProgress(src, n, total) {
    if (n < total) this.indexing.set(src, [n, total]); else this.indexing.delete(src);
    if (this.editor.el.classList.contains('searching')) this.updateStatus(this.lastCount);
  }

  // OCR progress: (done, total) while running, null when finished.
  ocrProgress(done, total) {
    this.ocrState = done === null ? null : [done, total];
    this.updateStatus(this.lastCount);
  }

  get ocrSource() {
    const page = this.editor.pages[this.editor.viewer.currentIndex];
    return page?.kind === 'pdf' ? page.src || 'main' : null;
  }

  updateStatus(count) {
    this.lastCount = count;
    const parts = [];
    if (count !== undefined) parts.push(count === 0 ? 'No results' : `${count} result${count === 1 ? '' : 's'}`);
    for (const [n, total] of this.indexing.values()) parts.push(`indexing PDF ${n}/${total}…`);
    const src = this.ocrSource;
    const idx = this.editor.doc.textIndexes?.[src];
    const scanned = idx?.complete && !Object.values(idx.pages).some((s) => s && s.trim());
    if (scanned) {
      parts.push('this PDF has no text layer (scanned) – only typed notes are searchable');
    }
    const ocr = this.editor.doc.ocr?.[src];
    const partly = ocr && Object.keys(ocr.pages).length;
    if (this.ocrState) parts.push(`recognising text ${this.ocrState[0]}/${this.ocrState[1]}…`);
    const showOcr = this.editor.app.info?.platform !== 'web' && this.editor.app.info?.platform !== 'android' &&
      (scanned || partly || this.ocrState || (idx?.complete && Object.values(idx.pages).some((s) => !s || !String(s).trim())));
    this.ocrBtn.style.display = showOcr ? '' : 'none';
    this.ocrBtn.textContent = this.ocrState ? 'Stop' : 'Recognize text (OCR)';
    this.status.textContent = parts.join(' · ');
  }

  search() {
    const q = this.input.value;
    this.results.replaceChildren();
    if (!q.trim()) { this.updateStatus(); return; }
    const d = this.editor.doc;
    const hits = searchNotebook(d.nb, d.textIndexes || {}, d.pages, q, 500);
    this.updateStatus(hits.length);
    const board = this.editor.isBoard;
    for (const hit of hits) {
      const sn = hit.snippet;
      const nq = normalize(q).trim();
      const i = fold(sn).indexOf(nq);
      const snip = h('div', { class: 'result-snippet' });
      if (i >= 0) snip.append(sn.slice(0, i), h('mark', {}, sn.slice(i, i + nq.length)), sn.slice(i + nq.length));
      else snip.textContent = sn;
      this.results.append(h('button', { class: 'result', onclick: () => this.editor.goToHit(hit, q) },
        h('div', { class: 'result-page' }, board ? 'Board' : `Page ${hit.pageIndex + 1}`, hit.source === 'note' ? h('span', { class: 'tag' }, 'note') : null),
        snip));
    }
  }
}
