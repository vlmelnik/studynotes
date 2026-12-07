// pdf.js wrapper: incremental loading over the sn:// protocol (HTTP range
// requests, so a 300 MB script opens instantly), a page-proxy LRU and a
// prioritised render queue shared by all open notebooks.
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import { libUrl } from './lib-url.js';
import { extensions } from './extensions.js';
import { imageRects } from '../shared/pdf-images.js';
import { detectWorksheet } from '../shared/pdf-worksheet.js';

const appAsset = (p) => (typeof URL === 'function' && typeof document !== 'undefined' && document.baseURI
  ? new URL(p, document.baseURI).href
  : `sn://app/${p}`);
pdfjs.GlobalWorkerOptions.workerSrc = appAsset('pdf.worker.min.mjs');
export const Util = pdfjs.Util;
export const TextLayer = pdfjs.TextLayer;

// ---------- render queue ----------
const MAX_CONCURRENT = 2;
const queue = [];
let running = 0;

function pump() {
  while (running < MAX_CONCURRENT && queue.length) {
    queue.sort((a, b) => a.priority - b.priority);
    const task = queue.shift();
    if (task.cancelled) continue;
    running++;
    task.run().then(task.resolve, task.reject).finally(() => { running--; pump(); });
  }
}

function enqueue(priority, run) {
  let task;
  const promise = new Promise((resolve, reject) => {
    task = { priority, run, resolve, reject, cancelled: false, cancelInner: null };
  });
  task.cancel = () => {
    task.cancelled = true;
    if (task.cancelInner) task.cancelInner();
    task.reject(new CancelError());
  };
  queue.push(task);
  queue.length && setTimeout(pump, 0);
  return { promise, task };
}

export class CancelError extends Error {
  constructor() { super('cancelled'); this.cancelled = true; }
}

export function isCancel(e) {
  return e && (e.cancelled || e.name === 'RenderingCancelledException' || /cancel/i.test(e.message || ''));
}

// ---------- document ----------
export class PdfDoc {
  // `file` is relative to the notebook folder (source.pdf, sources/<id>.pdf).
  static async open(rel, file = 'source.pdf', onProgress) {
    const task = pdfjs.getDocument({
      // a full sn:// address: a PDF opened only to read (reference reader)
      url: /^sn:\/\//.test(rel) ? rel : libUrl(rel, file),
      rangeChunkSize: 1 << 20,
      disableAutoFetch: true,
      cMapUrl: appAsset('cmaps/'),
      cMapPacked: true,
      standardFontDataUrl: appAsset('standard_fonts/'),
      wasmUrl: appAsset('wasm/'),
      iccUrl: appAsset('iccs/'),
      isEvalSupported: false,
      // Letters drawn as vector shapes (like other PDF readers) instead of through the system's
      // text engine, which fits every letter to the pixel grid: uneven spacing and angular curves in small print.
      disableFontFace: !(window.__app && window.__app.settings && window.__app.settings.pdfShapes === false),
      enableXfa: false,
    });
    if (onProgress) task.onProgress = onProgress;
    const proxy = await task.promise;
    return new PdfDoc(proxy, task);
  }

  constructor(proxy, loadingTask) {
    this.proxy = proxy;
    this.loadingTask = loadingTask;
    this.numPages = proxy.numPages;
    this.pageCache = new Map(); // n -> Promise<PDFPageProxy>, insertion order = LRU
    this.worksheets = new Map();
    this.destroyed = false;
  }

  outline() {
    return this.outlinePromise ??= (async () => {
      const walk = (nodes) => Promise.all(nodes.map(async (node) => {
        let page = null;
        try {
          const dest = typeof node.dest === 'string' ? await this.proxy.getDestination(node.dest) : node.dest;
          if (Array.isArray(dest)) {
            const ref = dest[0];
            if (Number.isInteger(ref)) page = ref + 1;
            else if (ref) page = (await this.proxy.getPageIndex(ref)) + 1;
          }
        } catch { /* an unresolved destination can still have children */ }
        return { title: node.title || '', page, items: await walk(node.items || []) };
      }));
      return walk(await this.proxy.getOutline() || []);
    })();
  }

  getPage(n) {
    let p = this.pageCache.get(n);
    if (p) {
      this.pageCache.delete(n);
      this.pageCache.set(n, p);
      return p;
    }
    p = this.proxy.getPage(n);
    this.pageCache.set(n, p);
    while (this.pageCache.size > 16) {
      const [oldN, oldP] = this.pageCache.entries().next().value;
      this.pageCache.delete(oldN);
      oldP.then((pg) => pg.cleanup()).catch(() => {});
    }
    return p;
  }

  // Page sizes at scale 1 with /Rotate applied (what the user sees).
  async pageSizes(onEach) {
    // Requests are batched: the worker answers them back to back instead of
    // paying one message round trip per page.
    const out = new Array(this.numPages);
    const BATCH = 64;
    for (let start = 1; start <= this.numPages; start += BATCH) {
      const end = Math.min(this.numPages, start + BATCH - 1);
      const jobs = [];
      for (let n = start; n <= end; n++) {
        jobs.push(this.proxy.getPage(n).then((page) => {
          const vp = page.getViewport({ scale: 1 });
          out[n - 1] = { w: Math.round(vp.width * 100) / 100, h: Math.round(vp.height * 100) / 100 };
          page.cleanup();
        }));
      }
      await Promise.all(jobs);
      if (onEach) onEach(end, this.numPages);
    }
    return out;
  }

  /**
   * Render page n at `scale` into a new canvas. Lower priority runs first.
   * Returns { promise, cancel }.
   */
  // `region` [x0, y0, x1, y1] (page units, as the user sees the page) renders
  // only that part, at the full scale: the way to stay sharp at a zoom where
  // the whole page would not fit into memory.
  render(n, scale, priority = 0, rotate = 0, region = null) {
    return this._render(n, scale, priority, rotate, region, null);
  }

  renderForDisplay(editor, n, scale, priority = 0, rotate = 0, region = null) {
    return this._render(n, scale, priority, rotate, region, editor);
  }

  _render(n, scale, priority, rotate, region, editor) {
    const { promise, task } = enqueue(priority, async () => {
      if (this.destroyed) throw new CancelError();
      const page = await this.getPage(n);
      if (task.cancelled) throw new CancelError();
      const rotation = (page.rotate + rotate) % 360;
      const vp = region
        ? page.getViewport({ scale, rotation, offsetX: -region[0] * scale, offsetY: -region[1] * scale })
        : page.getViewport({ scale, rotation });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, region ? Math.round((region[2] - region[0]) * scale) : Math.round(vp.width));
      canvas.height = Math.max(1, region ? Math.round((region[3] - region[1]) * scale) : Math.round(vp.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const rt = page.render({ canvas, canvasContext: ctx, viewport: vp, background: '#ffffff' });
      task.cancelInner = () => rt.cancel();
      try {
        await rt.promise;
      } catch (err) {
        canvas.width = canvas.height = 0; // free immediately, don't wait for GC
        throw err;
      }
      if (task.cancelled) { canvas.width = canvas.height = 0; throw new CancelError(); }
      // Only the viewer opts in: OCR, covers and saved assets use raw render().
      if (editor && extensions.passes.length) {
        await extensions.pagePass(canvas, {
          editor, scale, viewport: vp, cancelled: () => task.cancelled || this.destroyed,
          page: { index: n - 1, imageRects: async (v) => { const ol = await page.getOperatorList(); return imageRects(ol.fnArray, ol.argsArray, pdfjs.OPS, v.transform); } },
        });
      }
      if (task.cancelled || this.destroyed) { canvas.width = canvas.height = 0; throw new CancelError(); }
      return canvas;
    });
    return { promise, cancel: task.cancel, setPriority: (pr) => { task.priority = pr; } };
  }

  /** Only the part `r` (page units at scale 1) of page n, at `scale`. */
  async renderRegion(n, scale, rotate, r) {
    const page = await this.getPage(n);
    const vp = page.getViewport({ scale, rotation: (page.rotate + rotate) % 360 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil((r.x1 - r.x0) * scale));
    canvas.height = Math.max(1, Math.ceil((r.y1 - r.y0) * scale));
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport: vp, background: '#ffffff', transform: [1, 0, 0, 1, -r.x0 * scale, -r.y0 * scale] }).promise;
    return canvas;
  }

  async textContent(n) {
    const page = await this.getPage(n);
    return page.getTextContent();
  }

  worksheet(n, rotate = 0) {
    const key = `${n}:${rotate}`;
    if (!this.worksheets.has(key)) {
      const job = this.getPage(n).then(async (page) => {
        const [ops, text] = await Promise.all([page.getOperatorList(), page.getTextContent()]);
        return detectWorksheet(ops, text, pdfjs.OPS, page.getViewport({ scale: 1, rotation: 0 }), page.rotate + rotate);
      }).catch((err) => { this.worksheets.delete(key); throw err; });
      this.worksheets.set(key, job);
      // Large notebooks only need nearby or recently read worksheet pages.
      if (this.worksheets.size > 48) this.worksheets.delete(this.worksheets.keys().next().value);
    }
    return this.worksheets.get(key);
  }

  async pageText(n) {
    const tc = await this.textContent(n);
    let s = '';
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      s += it.str;
      s += it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : '');
    }
    return s;
  }

  // rotate: the user's extra rotation of the page (0 / 90 / 180 / 270).
  async viewport(n, scale = 1, rotate = 0) {
    const page = await this.getPage(n);
    return page.getViewport({ scale, rotation: (page.rotate + rotate) % 360 });
  }

  destroy() {
    this.destroyed = true; // queued tasks for this doc fail fast
    this.loadingTask.destroy();
  }
}
