/* The Guide's screenshots: the real app, off-screen, with made-up English
   content and a ring around the place the topic talks about.
   Run npm run build, then node tools/guide/shots.js [id …]. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { launch, root } = require('../../test/e2e/harness/app');
const { writeScannedPdf } = require('../../test/e2e/fixtures/scanned-pdf');
const scenes = require('./scenes');
const word = require('./word');

// The app is laid out at 960 × 600 and drawn at 1280 × 800, so it stays readable in the Guide.
const VIEW = { width: 960, height: 600 };
const SIZE = { width: 1280, height: 800 };
// A wider layout where the narrow toolbar would hide the control in "More".
const WIDE = { dictation: { width: 1152, height: 720 } };

const button = (win, name) => win.getByRole('button', { name, exact: true });
const more = (win) => win.locator('.bar-btn[title="More"]');
const menuItem = (win, text) => win.locator('.menu .menu-item', { hasText: text });

async function notebook({ ed }, title, { paper = 'lined', pages = 1 } = {}) {
  await ed(async ({ title, paper, pages }) => {
    const app = window.__app;
    app.settings.mouseDraws = true;
    await app.openNotebook(await window.api.createNotebook('', { title, paper, pageCount: pages }));
  }, { title, paper, pages });
  await ed(() => new Promise((resolve) => setTimeout(resolve, 300)));
}

// Text boxes: [x, y, text, heading level] on a page.
async function write({ ed }, rows, page = 0) {
  await ed(({ rows, page }) => {
    const editor = window.__app.active;
    const pageId = editor.pages[page].id;
    rows.forEach(([x, y, text, level], i) => {
      const size = level === 1 ? 22.5 : level === 2 ? 18 : 15;
      editor.addText(pageId, {
        id: `demo-${page}-${i}`, x, y, w: 420, fs: size, c: level ? '#1f3f8f' : '#1c1c1e', b: !!level, lay: 'f',
        text, ...(level ? { html: `<span data-heading="${level}">${text}</span>` } : {}),
      });
    });
    editor.finishEditing(true);
    editor.setTool('pen');
  }, { rows, page });
}

async function ink({ ed }, strokes) {
  await ed((strokes) => {
    const editor = window.__app.active;
    const page = editor.pages[0];
    editor.setPageData(page.id, { ...editor.pageData(page.id), strokes: strokes.map((s, i) => ({
      id: `demo-ink-${i}`, t: s.t || 'pen', c: s.c || '#203d62', s: s.s || 2.6, pf: s.t === 'hl' ? 0 : 1, sp: 1,
      p: s.points.flatMap(([x, y]) => [x, y, 0.55]),
    })) });
  }, strokes);
}

const line = (x1, y1, x2, y2, bow = 0) => Array.from({ length: 24 }, (_, i) => {
  const t = i / 23;
  return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t + Math.sin(t * Math.PI) * bow];
});
const ellipse = (cx, cy, rx, ry) => Array.from({ length: 40 }, (_, i) => {
  const a = i / 36 * Math.PI * 2 + Math.PI;
  return [cx + Math.cos(a) * rx * (1 + .03 * Math.sin(3 * a)), cy + Math.sin(a) * ry];
});
const handwriting = (dx, dy, scale = 1) => word.map((points) => ({ points: points.map(([x, y]) => [dx + x * scale, dy + y * scale]), s: 2.4 }));

async function lecturePdf(file) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold);
  const pages = [
    ['Photosynthesis', ['Plants turn light into chemical energy.', 'The reaction takes place in the chloroplasts.', 'Water is split and oxygen is released.', 'Carbon dioxide is fixed in the Calvin cycle.']],
    ['Light reactions', ['Chlorophyll absorbs red and blue light.', 'Electrons move along the transport chain.']],
    ['The Calvin cycle', ['Three turns fix three molecules of carbon dioxide.']],
  ];
  for (const [title, lines] of pages) {
    const page = doc.addPage([480, 620]);
    page.drawText(title, { x: 40, y: 560, size: 28, font: bold, color: rgb(0.1, 0.2, 0.45) });
    lines.forEach((text, i) => page.drawText(text, { x: 40, y: 510 - i * 34, size: 15, font }));
    ['Light', 'Water', 'Sugar', 'Oxygen'].forEach((name, i) => {
      const x = 40 + i * 106;
      page.drawRectangle({ x, y: 270, width: 84, height: 40, color: rgb(0.88, 0.94, 0.86), borderColor: rgb(0.25, 0.5, 0.3), borderWidth: 1.2 });
      page.drawText(name, { x: x + 20, y: 285, size: 14, font });
    });
  }
  await fs.writeFile(file, await doc.save());
}

async function openFile({ ed }, file) {
  await ed(async (file) => {
    const [rel] = await window.api.importFiles('', [file]);
    await window.__app.openNotebook(rel);
  }, file);
  await ed(() => new Promise((resolve) => setTimeout(resolve, 900)));
}

const fit = ({ ed }) => ed(() => { const v = window.__app.active.viewer; v.fitWidth(); v.scrollToPage(0); });

// A button in the toolbar, or the same entry in "More" when the bar is too narrow for it.
async function tool(win, name, entry) {
  const direct = button(win, name);
  if (await direct.isVisible()) return direct;
  await more(win).click();
  return menuItem(win, entry);
}

const shots = {
  async pdf(s) {
    const file = path.join(s.tmp, 'Photosynthesis.pdf');
    await lecturePdf(file);
    await openFile(s, file);
    await fit(s);
    await ink(s, [
      { t: 'hl', c: '#ffe14d', s: 16, points: line(42, 105, 292, 105) },
      { c: '#c92a2a', points: line(40, 150, 262, 151, 2) },
      { c: '#1c64f2', points: ellipse(300, 335, 52, 30) },
      ...handwriting(120, 270, .8),
    ]);
    await s.ed(() => { const e = window.__app.active; e.setTool('pen'); e.viewer.setZoom(1.12); e.viewer.scrollToPage(0); });
    await button(s.win, 'Highlighter (H)').click();
    return [button(s.win, 'Highlighter (H)'), await tool(s.win, 'Export PDF', 'Export')];
  },

  async 'study-capture'(s) {
    await notebook(s, 'Biology');
    await write(s, [[60, 60, 'Cell structure', 1], [60, 110, 'The nucleus holds the genetic material.'], [60, 140, 'Mitochondria release energy.']]);
    await fit(s);
    await more(s.win).click();
    return [menuItem(s.win, 'Study session')];
  },

  async folders(s) {
    await s.ed(async () => {
      for (const name of ['Biology', 'History', 'Mathematics']) await window.api.createFolder('', name);
      for (const [title, paper] of [['Exam revision', 'grid'], ['Lab report', 'blank'], ['Lecture notes', 'lined']]) {
        await window.api.createNotebook('', { title, paper, pageCount: 1 });
      }
      await window.__app.library.load('');
    });
    await s.win.locator('.nb-card', { hasText: 'Lecture notes' }).click({ button: 'right' });
    return [menuItem(s.win, 'Move to')];
  },

  async contents(s) {
    await notebook(s, 'Chemistry', { pages: 2 });
    await write(s, [[60, 60, 'Atoms and bonds', 1], [60, 120, 'Ionic bonds', 2], [60, 160, 'One atom gives an electron to the other.'],
      [60, 230, 'Covalent bonds', 2], [60, 270, 'Two atoms share a pair of electrons.']]);
    await write(s, [[60, 60, 'Reaction rates', 1], [60, 120, 'Temperature', 2]], 1);
    await s.ed(() => { const e = window.__app.active; if (e.settings.sidebarHidden) e.toggleSidebar(); });
    await s.win.getByRole('button', { name: 'Contents' }).first().click();
    await fit(s);
    return [s.win.getByRole('button', { name: 'Contents' }).first()];
  },

  async drive(s) {
    await s.ed(() => {
      window.__testApi.stub('cloud:info', () => ({ configured: true, account: null, status: {} }));
      window.__app.showSettings('sync');
    });
    return [button(s.win, 'Sign in with Google')];
  },

  async backups(s) {
    await s.ed(() => window.__app.showSettings('library'));
    // The test library lives in a temporary folder: show a neutral path instead.
    await s.win.locator('.settings-pane .path').evaluate((el) => { el.textContent = 'Documents\\StudyNotes'; });
    return [button(s.win, 'Back up all notes…'), button(s.win, 'Import notes…')];
  },

  async ai(s) {
    await s.ed(() => { window.__app.settings.ai = { enabled: true, via: 'claudecode' }; window.__app.settings.sidebarHidden = true; });
    await notebook(s, 'Biology');
    await write(s, [[60, 60, 'Osmosis', 1], [60, 110, 'Water crosses a membrane towards the'], [60, 140, 'more concentrated solution.']]);
    const open = s.win.locator('.ai-btn');
    await open.click();
    await s.win.locator('.ai-panel').waitFor();
    await delay(900);
    await s.win.locator('.ai-panel textarea').first().fill('Summarise this page in three points');
    await fit(s);
    return [open, s.win.locator('.ai-panel')];
  },

  async dictation(s) {
    await s.ed(() => { window.__app.settings.speech = { ...window.__app.settings.speech, enabled: true }; });
    await notebook(s, 'Lecture notes');
    await write(s, [[60, 60, 'Dictated notes', 1], [60, 110, 'The French Revolution began in 1789.'], [60, 140, 'It ended the absolute monarchy.']]);
    await fit(s);
    return [s.win.locator('.mic-btn').first()];
  },

  async liveInk(s) {
    await notebook(s, 'Handwriting');
    // Left of the menu that opens next, so the whole word stays visible.
    await ink(s, handwriting(-85, -60, 1.1));
    await write(s, [[62, 235, 'Words you write turn into typed text.']]);
    await fit(s);
    await s.ed(() => { window.__app.settings.liveInk = true; });
    await more(s.win).click();
    return [menuItem(s.win, 'Handwriting becomes text')];
  },

  async editableScans(s) {
    const file = path.join(s.tmp, 'Scanned letter.pdf');
    // Short lines: the menu covers the right half of the page.
    await writeScannedPdf(s.ed, file, ['Meeting notes', '', 'The library opens at nine.', 'Return books within three weeks.',
      'Quiet room on the second floor.']);
    await openFile(s, file);
    await fit(s);
    return [await tool(s.win, 'Make the text of this page editable (scans, photos, PDFs)', 'Make text editable')];
  },

  async mcp(s) {
    await s.ed(() => window.__app.showSettings('ai'));
    await s.win.getByRole('radio', { name: /Claude app/ }).click();
    const setup = s.win.locator('.ai-way-body').first();
    // Start the view at the way-to-use cards, so none of them is cut in half.
    await setup.evaluate((el) => {
      const pane = el.closest('.settings-pane');
      const card = pane.querySelector('[role="radio"]');
      pane.scrollTop += card.getBoundingClientRect().top - pane.getBoundingClientRect().top - 12;
    });
    return [s.win.locator('.ai-way-body .switch').first()];
  },
};

// A ring around each place; drawn over the page, above menus and dialogs.
async function mark(win, targets, view) {
  for (const target of targets) {
    await target.waitFor({ timeout: 5000 });
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    assert.ok(box && box.width > 0 && box.y >= 0 && box.y + box.height <= view.height + 1, 'the marked control is on screen');
    await win.evaluate(({ x, y, width, height }) => {
      const ring = document.createElement('div');
      const left = Math.max(2, x - 5), top = Math.max(2, y - 5);
      ring.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:${Math.min(innerWidth - 2, x + width + 5) - left}px;` +
        `height:${Math.min(innerHeight - 2, y + height + 5) - top}px;border:3px solid #ff5a36;border-radius:12px;` +
        'box-shadow:0 0 0 4px rgba(255,90,54,.22),0 0 16px rgba(255,90,54,.5);pointer-events:none;z-index:100000';
      document.body.append(ring);
    }, box);
  }
}

async function shoot(id) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-guide-shot-'));
  const errors = [];
  let app;
  try {
    // The AI topic shows a ready assistant: the same stand-in the study clip uses.
    const env = id === 'ai' ? await scenes['study-roles'].env(tmp) : id === 'dictation' ? { STUDYNOTES_SPEECH_FAKE: '1' } : {};
    const session = await launch({ tmp, viewport: null, env: { STUDYNOTES_E2E_OFFSCREEN: '1', ...env }, errors });
    ({ app } = session);
    const { win, ed } = session;
    const cdp = await win.context().newCDPSession(win);
    const view = WIDE[id] || VIEW;
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...view, deviceScaleFactor: SIZE.width / view.width, mobile: false });
    await win.addStyleTag({ content: '.toast-host { visibility: hidden }' });
    const targets = await shots[id]({ win, ed, tmp });
    // No control keeps a hover look from the last click.
    await win.mouse.move(view.width / 2, view.height - 2);
    await delay(700);
    await mark(win, targets, view);
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const bytes = await win.evaluate(async ({ data, width, height }) => {
      const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob());
      const canvas = new OffscreenCanvas(width, height);
      const g = canvas.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(bitmap, 0, 0, width, height);
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: 0.86 })).arrayBuffer())];
    }, { data, ...SIZE });
    assert.deepEqual(errors, [], 'no page errors while taking ' + id);
    const file = path.join(root, 'docs/guide/media', id + '.webp');
    await fs.writeFile(file, Buffer.from(bytes));
    console.log(`${file} (${bytes.length} bytes)`);
  } finally {
    await app?.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

(async () => {
  const ids = process.argv.slice(2);
  for (const id of ids.length ? ids : Object.keys(shots)) {
    assert.ok(Object.hasOwn(shots, id), 'Unknown guide screenshot: ' + id);
    await shoot(id);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
