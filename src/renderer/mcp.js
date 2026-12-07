// Claude (MCP): runs the tools that come in over the local pipe (see
// src/main/mcp-server.js, src/shared/mcp-tools.js). Reading works on closed
// notebooks too; writing opens the notebook and goes through the editor, so
// the change is visible at once and Ctrl+Z undoes it.
import { toast, confirmDialog } from './ui.js';
import { ANSWER_BLOCKS, checkBlocks, contentBoxes, layoutAnswer, layoutNotes, notesStyle } from '../shared/notes-layout.js';
import { answerColor, areaFilled, areaId } from '../shared/pdf-worksheet.js';
import { fontCss, setBoxHtml } from './editor-objects.js';
import { PdfDoc } from './pdfdoc.js';
import { notebookText, freeSpot, findNotebook } from '../shared/mcp-tools.js';
import { buildDrawing, drawFrame } from '../shared/worksheet-draw.js';
import { plainToHtml } from '../shared/richtext.js';
import { checkPlan, applyPlan, describePlan } from '../shared/ai-plan.js';
import { uid } from './tools.js';
import { round2 } from '../shared/geometry.js';

const PAPERS = new Set(['blank', 'lined', 'grid', 'dots']);

// text width as the text box will show it (canvas, same font)
let canvas;
function measureText(text, r) {
  canvas ||= document.createElement('canvas').getContext('2d');
  canvas.font = `${r.i ? 'italic ' : ''}${r.b ? '700' : '400'} ${r.fs || 15}px ${fontCss(r.ff)}`;
  return canvas.measureText(text).width;
}

export class McpTools {
  constructor(app) {
    this.app = app;
    window.api.onMcpCall(async ({ id, name, args }) => {
      try {
        const result = await this.run(name, args || {});
        window.api.mcpResult(id, { ok: true, result });
      } catch (err) {
        window.api.mcpResult(id, { ok: false, error: String((err && err.message) || err) });
      }
    });
  }

  get enabled() { return !!this.app.settings.mcp; }

  async setEnabled(on) {
    const r = await window.api.mcpSetEnabled(!!on);
    this.app.settings.mcp = !!r;
    this.app.saveSettings();
    return r;
  }

  // ---------- helpers ----------
  async allNotebooks(folder = '') {
    const out = [];
    const walk = async (rel, depth) => {
      if (depth > 12) return;
      const r = await window.api.list(rel);
      for (const n of r.notebooks) out.push({ path: n.path, title: n.title, pages: n.pageCount, modified: n.modified, kind: n.kind });
      for (const f of r.folders) await walk(f.path, depth + 1);
    };
    await walk(folder, 0);
    return out;
  }

  async notebookFor(ref) {
    const nb = findNotebook(await this.allNotebooks(), ref);
    if (!nb) throw new Error(`No notebook "${ref}". Use list_notebooks to see the names.`);
    return nb;
  }

  openEditor(rel) { const t = this.app.editors.find(({ editor }) => editor.rel === rel); return t && t.editor; }

  async editorFor(rel) { return this.openEditor(rel) || this.app.openNotebook(rel); }

  pageIndex(editor, n) {
    const i = Math.floor(Number(n)) - 1;
    if (!(i >= 0 && i < editor.pages.length)) throw new Error(`Page ${n} does not exist (the notebook has ${editor.pages.length} pages).`);
    return i;
  }

  async readWithWorksheets(rel, notebook, ed, pageData, textIndex, options) {
    const docs = new Map();
    const getPdf = (src) => {
      const file = notebook.sources?.[src]?.file || (src === 'main' ? 'source.pdf' : null);
      if (file && !docs.has(src)) docs.set(src, PdfDoc.open(rel, file));
      return docs.get(src);
    };
    try {
      // PDF imports only get persistent page IDs on first open. Read them
      // without opening an editor or changing the notebook.
      if (notebook.needsInit && !notebook.pages.length) {
        const pdf = await getPdf('main')?.catch(() => null);
        if (pdf) notebook.pages = Array.from({ length: pdf.numPages }, (_, i) => ({ id: i + 1, kind: 'pdf', pdfPage: i + 1 }));
      }
      return await notebookText(notebook, pageData, textIndex, {
        ...options,
        loadWorksheet: async (p) => {
          try {
            if (ed) {
              const worksheet = await ed.worksheet(p);
              pageData[p.id] = ed.pageData(p.id);
              return worksheet;
            }
            const pdf = await getPdf(p.src || 'main');
            return await pdf?.worksheet(p.pdfPage, p.rot || 0);
          } catch { return null; } // Indexed text can still be read if a PDF source is unavailable.
        },
      });
    } finally {
      for (const job of docs.values()) job.then((doc) => doc.destroy()).catch(() => {});
    }
  }

  async fillAnswers(a) {
    if (!Array.isArray(a.answers) || !a.answers.length || a.answers.length > 80) throw new Error('Send between 1 and 80 answers.');
    const nb = await this.notebookFor(a.notebook);
    const ed = await this.editorFor(nb.path);
    const index = this.pageIndex(ed, a.page);
    const page = ed.pages[index];
    if (page.kind !== 'pdf') throw new Error('fill_answers requires a PDF worksheet page.');
    if (ed.readOnly) throw new Error('This notebook is read-only.');
    const worksheet = await ed.worksheet(page);
    if (!worksheet) throw new Error('Could not read the PDF worksheet.');
    await document.fonts?.ready;
    if (ed.destroyed || ed.pages[index] !== page) throw new Error('The page changed. Call read_notebook and try again.');
    if (!this.app.hasPro() || !this.enabled) throw new Error('Claude access is unavailable in StudyNotes.');
    ed.finishEditing();
    const before = ed.pageData(page.id);
    const texts = before.texts.slice();
    let z = texts.reduce((max, t) => Math.max(max, t.z || 0), 0);
    const style = notesStyle(this.app.settings.notesStyle, ed.doc.nb.notesStyle);
    const byId = new Map(worksheet.areas.map((area, i) => [areaId(index + 1, i), area]));
    const probe = document.createElement('div');
    probe.className = 'textbox';
    Object.assign(probe.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'nowrap', width: 'max-content' });
    document.body.append(probe);
    const math = new Map();
    const measureMath = (html, { fs, ff }) => {
      const key = fs + ':' + html;
      if (!math.has(key)) {
        Object.assign(probe.style, { fontSize: fs + 'px', fontFamily: fontCss(ff) });
        setBoxHtml(probe, { html, fs, c: '#000000' });
        const { width, height } = probe.getBoundingClientRect();
        math.set(key, { width, height });
      }
      return math.get(key);
    };
    const results = [];
    try {
      for (const answer of a.answers) {
        const area = typeof answer?.area === 'string' ? answer.area : '';
        const box = byId.get(area);
        const data = { ...before, texts };
        const fail = (reason) => results.push({ area, ok: false, fits_chars: 0, reason });
        if (!box || box.kind !== 'box') { fail('Use an answer box id from read_notebook.'); continue; }
        if (areaFilled(box, data)) { fail('The area is already filled.'); continue; }
        if (JSON.stringify(answer.blocks ?? null).length > 20000) { fail('The answer is too long.'); continue; }
        const { blocks, problems } = checkBlocks(answer.blocks, ANSWER_BLOCKS);
        if (problems.length) { fail(problems.join('; ')); continue; }
        if (answer.color !== undefined && (typeof answer.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(answer.color))) { fail('Use a #RRGGBB colour.'); continue; }
        const r = layoutAnswer(box, blocks, {
          fs: style.fs, ff: style.ff, color: answerColor(answer.color ?? this.app.settings.answerColor),
          measure: measureText, measureMath, newId: uid, pageHeight: page.h, marks: worksheet.marks,
          obstacles: [...contentBoxes(data), ...worksheet.areas.filter((area) => area !== box)],
        });
        if (r.texts.length) {
          for (const t of r.texts) texts.push({ ...t, z: ++z });
          results.push({ area, ok: true, size_used: r.size_used });
        } else results.push({ area, ok: false, fits_chars: r.fits_chars });
      }
    } finally { probe.remove(); }
    if (texts.length > before.texts.length) {
      if (!ed.commitPlan({ pages: ed.pages, changes: [{ pageId: page.id, before, after: { ...before, texts } }] })) {
        throw new Error('This notebook is read-only.');
      }
      ed.viewer.scrollToPage(index);
      toast('Worksheet answers added');
    }
    return results;
  }

  async draw(a) {
    if (!Array.isArray(a.items) || !a.items.length || a.items.length > 300) throw new Error('Send between 1 and 300 items.');
    if (a.color !== undefined && (typeof a.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(a.color))) throw new Error('Use a #RRGGBB colour.');
    if (JSON.stringify(a.items).length > 200000) throw new Error('The drawing is too large.');
    const nb = await this.notebookFor(a.notebook);
    const ed = await this.editorFor(nb.path);
    const index = this.pageIndex(ed, a.page);
    const page = ed.pages[index];
    if (page.kind === 'board') throw new Error('Drawing on boards is not supported yet.');
    if (ed.readOnly) throw new Error('This notebook is read-only.');
    let area = null;
    if (a.area != null) {
      if (page.kind !== 'pdf') throw new Error('Areas are on PDF worksheet pages only. Leave out "area" to draw in page points.');
      const worksheet = await ed.worksheet(page);
      if (!worksheet) throw new Error('Could not read the PDF worksheet.');
      area = worksheet.areas.find((_, i) => areaId(index + 1, i) === a.area);
      if (!area) throw new Error(`Page ${index + 1} has no area "${a.area}". Use an area id from read_notebook.`);
    }
    await document.fonts?.ready;
    if (ed.destroyed || ed.pages[index] !== page) throw new Error('The page changed. Call read_notebook and try again.');
    if (!this.app.hasPro() || !this.enabled) throw new Error('Claude access is unavailable in StudyNotes.');
    if (a.axis_max != null && (typeof a.axis_max !== 'object' || Array.isArray(a.axis_max))) throw new Error('axis_max is an object like {"x": 400, "y": 1.5}.');
    // An invalid axis_max is an error (drawFrame says which), never a silent default.
    const frame = drawFrame(page, area, { axisMax: { x: a.axis_max?.x, y: a.axis_max?.y }, relative: a.coordinates === 'area' });
    const r = buildDrawing(a.items, {
      frame, color: answerColor(a.color ?? this.app.settings.answerColor), ff: ed.toolState.text.ff, measure: measureText, newId: uid,
    });
    const problems = r.problems.map((p) => '- ' + p).join('\n');
    if (!r.drawn) throw new Error('Nothing was drawn.\n' + problems);
    ed.finishEditing();
    const before = ed.pageData(page.id);
    let z = before.texts.reduce((max, t) => Math.max(max, t.z || 0), 0);
    const after = { ...before, strokes: [...before.strokes, ...r.strokes], texts: [...before.texts, ...r.texts.map((t) => ({ ...t, z: ++z }))] };
    if (!ed.commitPlan({ pages: ed.pages, changes: [{ pageId: page.id, before, after }] })) throw new Error('This notebook is read-only.');
    ed.viewer.scrollToPage(index);
    toast('Drawing added');
    return `Drew ${r.drawn} item(s) on page ${index + 1}${area ? ` in ${a.area}` : ''} of "${nb.title}" (${r.strokes.length} strokes, ${r.texts.length} labels) as one undo step.`
      + (problems ? `\nLeft out:\n${problems}` : '');
  }

  // ---------- tools ----------
  async run(name, a) {
    if (!this.enabled) throw new Error('Claude access is switched off in StudyNotes (Settings → Add-ons).');
    if (!this.app.hasPro()) throw new Error('Claude access is part of StudyNotes Pro (Settings → About).');
    switch (name) {
      case 'list_notebooks': {
        const list = await this.allNotebooks(a.folder || '');
        if (!list.length) return 'The library has no notebooks' + (a.folder ? ' in this folder.' : '.');
        return list.map((n) => `- ${n.title} (path: ${n.path}, ${n.pages} pages${n.kind === 'board' ? ', board' : ''}, changed ${n.modified ? new Date(n.modified).toISOString().slice(0, 10) : '?'})`).join('\n');
      }
      case 'read_notebook': {
        const nb = await this.notebookFor(a.notebook);
        const ed = this.openEditor(nb.path);
        let notebook, pageData, textIndex;
        if (ed) {
          notebook = { title: ed.doc.nb.title || nb.title, pages: ed.pages };
          pageData = Object.fromEntries(ed.pages.map((p) => [p.id, ed.pageData(p.id)]));
          textIndex = ed.doc.textIndexes || {};
        } else {
          const raw = await window.api.readNotebook(nb.path);
          notebook = { title: raw.title || nb.title, pages: raw.pages || [], sources: raw.sources, needsInit: raw.hasPdf && raw.needsInit };
          pageData = (await window.api.readPages(nb.path)) || {};
          textIndex = {};
          const srcs = new Set(['main', ...Object.keys(raw.sources || {})]);
          for (const src of srcs) textIndex[src] = await window.api.readText(nb.path, src).catch(() => null);
        }
        const options = { from: a.from || 1, to: a.to || Infinity, maxPages: 40 };
        const r = await this.readWithWorksheets(nb.path, notebook, ed, pageData, textIndex, options);
        const noIndex = notebook.pages.some((p) => p.kind === 'pdf' && !(textIndex[p.src || 'main'] && textIndex[p.src || 'main'].pages));
        return r.text + (noIndex ? '\n(Some PDF pages have no text yet: their text is read when the notebook is opened in StudyNotes.)\n' : '');
      }
      case 'search_notes': {
        const hits = await window.api.search(String(a.query));
        if (!hits || !hits.length) return `Nothing found for "${a.query}".`;
        const lines = [];
        for (const nb of hits) {
          if (nb.titleMatch && !(nb.hits || []).length) lines.push(`- ${nb.title} (path: ${nb.path}): the title matches`);
          for (const h of nb.hits || []) lines.push(`- ${nb.title} (path: ${nb.path}), page ${h.pageIndex + 1} [${h.source === 'pdf' ? 'PDF text' : 'note'}]: ${h.snippet}`);
        }
        return lines.slice(0, 200).join('\n') || `Nothing found for "${a.query}".`;
      }
      case 'add_text': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const index = this.pageIndex(ed, a.page);
        const page = ed.pages[index];
        if (page.kind === 'pdf') throw new Error('This tool only writes on paper pages. Use fill_answers for PDF answer boxes or write_notes for notes on a new page.');
        if (page.kind === 'board') throw new Error('Adding text to boards is not supported yet.');
        const text = String(a.text).replace(/\r/g, '').trim();
        if (!text) throw new Error('The text is empty.');
        const fs = Number(a.size) || ed.toolState.text.size || 14;
        const lines = text.split('\n').length;
        const spot = freeSpot(page, ed.pageData(page.id), { fs, lines });
        if (!spot) throw new Error(`Page ${index + 1} is full. Add a page (add_page) and write there.`);
        const t = {
          id: uid(), x: round2(spot.x), y: round2(spot.y), w: round2(spot.w), fs, c: ed.toolState.pen.color || '#1c1c1e',
          text, ff: ed.toolState.text.ff, b: !!a.bold, i: false, u: false, lines,
        };
        if (text.includes('\n')) t.html = plainToHtml(text);
        ed.tools.placeObjects(index, { texts: [t] });
        ed.viewer.scrollToPage(index);
        toast(`Claude added text on page ${index + 1}`);
        return `Added a text box on page ${index + 1} of "${nb.title}".`;
      }
      case 'add_page': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const after = Math.floor(Number(a.after));
        if (!(after >= 0 && after <= ed.pages.length)) throw new Error(`"after" must be between 0 and ${ed.pages.length}.`);
        const paper = PAPERS.has(a.paper) ? a.paper : 'lined';
        if (after === 0) ed.insertPage(0, paper, 'before'); else ed.insertPage(after - 1, paper, 'after');
        const n = after + 1;
        if (a.title && String(a.title).trim()) {
          const page = ed.pages[n - 1];
          const title = String(a.title).trim();
          ed.tools.placeObjects(n - 1, { texts: [{ id: uid(), x: 40, y: 40, w: round2(page.w - 80), fs: 22, c: '#1c1c1e', text: title, ff: ed.toolState.text.ff, b: true, i: false, u: false, lines: 1 }] });
          if (!ed.pages[n - 1].bm) ed.toggleBookmark(n - 1);
        }
        toast(`Claude added page ${n}`);
        return `Added page ${n} to "${nb.title}"${a.title ? ' with a bookmarked title' : ''}.`;
      }
      case 'apply_edit_plan': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const plan = typeof a.plan === 'string' ? JSON.parse(a.plan) : a.plan;
        const checked = checkPlan(plan, { pages: ed.pages, data: (id) => ed.pageData(id) }, { allowRemove: !!a.allow_remove });
        const problems = checked.problems.map((p) => `- change ${p.index + 1}: ${p.reason}`);
        if (!checked.ops.length) throw new Error('Nothing was changed.' + (problems.length ? '\n' + problems.join('\n') : ''));
        const r = applyPlan({ pages: ed.pages, data: (id) => ed.pageData(id) }, checked.ops, {
          newId: uid, fontSize: ed.toolState.text.size || 14, color: ed.toolState.pen.color || '#1c1c1e', font: ed.toolState.text.ff,
        });
        ed.commitPlan(r);
        toast(`Claude changed "${nb.title}" – Ctrl+Z undoes it`);
        return `Applied ${checked.ops.length} change(s) to "${nb.title}" (one undo step):\n${describePlan(checked.ops, ed.pages).map((l) => '- ' + l).join('\n')}`
          + (problems.length ? `\nLeft out:\n${problems.join('\n')}` : '');
      }
      case 'write_notes': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const index = this.pageIndex(ed, a.page);
        const { blocks, problems } = checkBlocks(a.blocks);
        if (!blocks.length) throw new Error('Nothing to write.\n' + problems.map((p) => '- ' + p).join('\n'));
        if (document.fonts && document.fonts.ready) await document.fonts.ready;
        const style = notesStyle(this.app.settings.notesStyle, ed.doc.nb.notesStyle);
        // pictures attached in the chat: stored in the notebook first
        const images = {};
        for (const b of blocks) {
          const f = b.type === 'image' && !images[b.ref] && this.app.chatFiles && this.app.chatFiles.get(b.ref);
          if (f && f.mime.startsWith('image/')) {
            let bytes = f.bytes, mime = f.mime;
            // a figure on a plain page: cut it out (keeps the original if that fails)
            if (b.remove_background && this.app.hasCap('bgRemove') && /png|jpe?g/.test(mime)) { try { bytes = new Uint8Array(await window.api.removeBackground(f.bytes)); mime = 'image/png'; } catch (err) { console.warn('remove_background', err); } }
            const it = await ed.insertImageBytes(bytes, mime, { index: Math.min(index, ed.pages.length - 1), x: 0, y: 0 });
            images[b.ref] = { src: it.src, w: it.w, h: it.h };
          }
        }
        const r = layoutNotes(blocks, index, {
          pages: ed.pages, data: (id) => ed.pageData(id), style, measure: measureText, newId: uid, images, place: { free_space: 'free', below: 'below' }[a.place] || 'next',
          newPage: (ref) => { const s = ed.styleOf(ref); return { id: uid(), kind: 'paper', paper: ref.kind === 'pdf' && s.paper === 'blank' ? 'lined' : s.paper, ...(s.pc && s.pc !== 'cream' ? { pc: s.pc } : {}), w: s.w, h: s.h }; },
        });
        ed.commitPlan(r);
        const first = r.placed[0];
        if (first) ed.viewer.scrollToPage(first.index);
        toast(`Claude wrote notes in "${nb.title}" – Ctrl+Z undoes them`);
        const where = r.placed.map((p) => `page ${p.index + 1}`).join(', ');
        return `Wrote ${blocks.length} block(s) on ${where}${r.added.length ? ` (${r.added.length} new page${r.added.length === 1 ? '' : 's'})` : ''} of "${nb.title}" as one undo step.`
          + (problems.length || r.problems.length ? '\nLeft out:\n' + [...problems, ...r.problems].map((p) => '- ' + p).join('\n') : '');
      }
      case 'clear_page': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const list = [...new Set((Array.isArray(a.pages) ? a.pages : [a.pages]).map((n) => this.pageIndex(ed, n)))].sort((x, y) => x - y);
        const changes = [];
        for (const i of list) {
          const p = ed.pages[i];
          const before = ed.pageData(p.id);
          if (!before.strokes.length && !before.texts.length && !before.items.length) continue;
          changes.push({ pageId: p.id, before, after: { ...before, strokes: [], texts: [], items: [] } });
        }
        if (!changes.length) return 'Those pages are already empty.';
        const names = list.map((i) => i + 1).join(', ');
        ed.viewer.scrollToPage(list[0]);
        if (!(await confirmDialog('Claude wants to clear pages', `Remove all ink, text, pictures and shapes from page ${names} of "${nb.title}"? You can undo this with Ctrl+Z.`, { okLabel: 'Clear', danger: true }))) {
          throw new Error('The user did not allow clearing the pages. Leave the old notes and ask what to do.');
        }
        ed.commitPlan({ pages: ed.pages, changes });
        return `Cleared page ${names} of "${nb.title}" (one undo step).`;
      }
      case 'fill_answers': return this.fillAnswers(a);
      case 'draw': return this.draw(a);
      case 'bookmark_page': {
        const nb = await this.notebookFor(a.notebook);
        const ed = await this.editorFor(nb.path);
        const index = this.pageIndex(ed, a.page);
        const on = a.on !== false;
        if (!!ed.pages[index].bm !== on) ed.toggleBookmark(index);
        return `Page ${index + 1} is ${on ? 'bookmarked' : 'no longer bookmarked'}.`;
      }
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }
}
