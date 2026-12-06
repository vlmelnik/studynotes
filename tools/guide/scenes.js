const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { root } = require('../../test/e2e/harness/app');
const { isScribble } = require('../../src/shared/geometry');
const { writeScannedPdf } = require('../../test/e2e/fixtures/scanned-pdf');

// Hand-drawn centre lines for "Notes". The letters have individual baselines and slant.
const word = [
  [[192, 197], [194, 187], [197, 175], [199, 164], [201, 156], [203, 158], [205, 166], [209, 175], [214, 185], [219, 194], [222, 195], [224, 185], [226, 172], [230, 160], [233, 156]],
  [[252, 177], [248, 174], [243, 175], [239, 179], [236, 185], [236, 191], [239, 196], [245, 196], [250, 192], [253, 186], [254, 179], [252, 177], [250, 180], [255, 183], [261, 181]],
  [[278, 158], [274, 166], [271, 174], [268, 183], [267, 190], [268, 195], [272, 198], [278, 197], [284, 192]],
  [[262, 175], [270, 174], [279, 174], [286, 172]],
  [[284, 189], [290, 188], [296, 184], [300, 180], [300, 177], [297, 175], [292, 176], [287, 180], [284, 186], [285, 193], [290, 197], [297, 197], [304, 194], [309, 189]],
  [[330, 176], [325, 174], [320, 175], [316, 178], [314, 182], [317, 185], [324, 187], [327, 191], [325, 195], [320, 198], [314, 199], [309, 197], [307, 194], [314, 193], [324, 194], [334, 192], [340, 188]],
];

const enlarge = ([x, y]) => [266 + (x - 266) * 1.5, 178 + (y - 178) * 1.5];

function hatchPoints() {
  // Keep the turns sharp enough for the detector, but vary slope, length, pressure and timing.
  const turns = [
    [177, 152], [234, 205], [194, 154], [250, 199], [211, 146],
    [279, 207], [238, 153], [293, 199], [251, 150], [317, 206],
    [281, 156], [339, 203], [297, 149], [355, 197], [320, 153], [372, 191],
  ].reverse().map(([x, y]) => enlarge([549 - x, y]));
  const result = [[...turns[0], 0.39, 0]];
  for (let i = 1; i < turns.length; i++) {
    const [x0, y0] = turns[i - 1], [x1, y1] = turns[i];
    for (const t of [0.23, 0.56, 0.82, 1]) {
      const bend = Math.sin(t * Math.PI) * Math.sin(i * 2.4 + t) * 2.3;
      const pressure = 0.52 + 0.12 * Math.sin(i * 1.7 + t * 5) + 0.05 * Math.sin(i * 3.1 + t * 12);
      result.push([x0 + (x1 - x0) * t + bend, y0 + (y1 - y0) * t - bend,
        pressure, 5 + Math.round(3 * (1 + Math.sin(i + t * 4)))]);
    }
  }
  assert.ok(isScribble({ p: result.flatMap(([x, y, pressure]) => [x, y, pressure]) }),
    'the hatch path meets the detector length and reversal thresholds');
  return result;
}

async function prepareNotebook({ win, ed }, { strokes = [], shapeHold = false, tool = 'Pen (P)' } = {}) {
    await ed(async ({ strokes, shapeHold }) => {
      const { __app: app, api } = window;
      const rel = await api.createNotebook('', { title: 'Sample notes', paper: 'blank', pageCount: 1 });
      await app.openNotebook(rel);
      Object.assign(app.settings, { mouseDraws: true, scribbleErase: true, shapeHold, smoothInk: false });
      const editor = app.active;
      const page = editor.pages[0];
      const ink = strokes.map((line, i) => ({
        id: 'demo-ink-' + i, t: 'pen', c: '#203d62', s: 3.7, pf: 1, sp: 1,
        p: line.flatMap(([x, y], j) => [x, y, 0.52 + 0.16 * Math.sin(j * 0.7 + i) - 0.19 * (j === 0 || j === line.length - 1)]),
      }));
      editor.setPageData(page.id, { ...editor.pageData(page.id), strokes: ink });
      editor.viewer.setZoom(1.16);
      editor.viewer.scrollToPage(0);
    }, { strokes, shapeHold });
    await win.getByRole('button', { name: tool, exact: true }).click();
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size);
    await hideTransientUi(win);
}

function hideTransientUi(win) {
  return win.addStyleTag({ content: '.toast-host, .page-badge, .zoom-pill { visibility: hidden }' });
}

async function pageTransform(ed) {
  const { left, top, zoom } = await ed(() => {
    const viewer = window.__app.active.viewer;
    const { left, top } = viewer.pageClientRect(0);
    return { left, top, zoom: viewer.zoom };
  });
  return ([x, y, ...rest]) => [left + x * zoom, top + y * zoom, ...rest];
}

const activePage = () => {
  const editor = window.__app.active;
  return editor.pageData(editor.pages[0].id);
};

async function finish({ caption, pauseUntil }, result, cut) {
  const skipped = cut ? cut.to - cut.from : 0;
  const duration = Math.max(5.15 + skipped, result + 1.95);
  await pauseUntil(duration - 0.65);
  caption('');
  return {
    duration, loopFade: 0.33, cut,
    camera: [
      { time: 0, zoom: 1 },
      { time: 0.24, zoom: 1 },
      { time: 1.18, zoom: 1.5 },
      { time: result + 0.28, zoom: 1.5 },
      { time: result + 1.21, zoom: 1 },
    ],
  };
}

function waitingCut(start, end) {
  return end - start > 1.25 ? { from: start + 0.45, to: end - 0.35 } : null;
}

const scribble = {
  prepare: (session) => prepareNotebook(session, { strokes: word.map((line) => line.map(enlarge)) }),
  async play(controls) {
    const { ed, hover, stroke, caption, pauseUntil, seconds } = controls;
    const onPage = await pageTransform(ed);
    assert.equal((await ed(activePage)).strokes.length, word.length, 'the opening page contains the handwritten word');
    const hatch = hatchPoints().map(onPage);
    await pauseUntil(0.50);
    await hover(onPage([101, 202]), true);
    await pauseUntil(0.83);
    await hover(onPage([116, 200]), true);
    caption('Scribble over it');
    await pauseUntil(1.12);
    await hover(hatch[0]);
    await pauseUntil(1.26);
    await stroke(hatch);
    const remaining = (await ed(activePage)).strokes.map(({ id }) => id);
    assert.deepEqual(remaining, [], 'scribbling erased every stroke in the word');
    const result = seconds();
    await pauseUntil(result + 0.42);
    caption('Ink erased');
    return finish(controls, result);
  },
};

async function circleInk({ ed, hover, drag, caption, pauseUntil }, scale = 1) {
  const onPage = await pageTransform(ed);
  const points = Array.from({ length: 34 }, (_, i) => {
    const a = i * Math.PI * 2 / 33;
    const radius = 1 + 0.035 * Math.sin(3 * a);
    return onPage([266 - 94 * Math.cos(a) * radius * scale, 176 - 51 * Math.sin(a) * radius * scale]);
  });
  await pauseUntil(0.52);
  await hover(points[0]);
  caption('Circle the ink');
  await pauseUntil(0.88);
  await drag(points);
  assert.equal(await ed(() => window.__app.active.tools.sel?.strokeIds.size), word.length, 'the lasso selected the word');
  return onPage;
}

const lasso = {
  prepare: (session) => prepareNotebook(session, { strokes: word, tool: 'Lasso (L)' }),
  async play(controls) {
    const { ed, hover, drag, caption, seconds } = controls;
    const before = (await ed(activePage)).strokes[0].p[0];
    const onPage = await circleInk(controls);
    const move = Array.from({ length: 24 }, (_, i) => onPage([263 + i * 5, 179 + i * 2]));
    caption('Drag the selection');
    await hover(move[0]);
    await controls.pauseUntil(seconds() + 0.36);
    await drag(move);
    assert.ok((await ed(activePage)).strokes[0].p[0] > before + 85, 'the selected ink moved');
    return finish(controls, seconds());
  },
};

const shapes = {
  prepare: (session) => prepareNotebook(session, { shapeHold: true }),
  async play(controls) {
    const { ed, hover, stroke, caption, pauseUntil, seconds } = controls;
    const onPage = await pageTransform(ed);
    const points = Array.from({ length: 43 }, (_, i) => {
      const a = i * Math.PI * 2 / 42 - Math.PI / 2;
      const radius = 72 + 6 * Math.cos(3 * a) + 2.7 * Math.sin(5 * a);
      return onPage([265 + Math.cos(a) * radius, 184 + Math.sin(a) * radius, 0.57]);
    });
    await pauseUntil(0.53);
    await hover(points[0], true);
    caption('Draw a rough circle');
    await pauseUntil(0.94);
    await stroke(points, { ms: 780, before: () => caption('Hold to snap') });
    const shape = (await ed(activePage)).strokes.at(-1);
    assert.ok(shape?.sh && shape.shape === 'ellipse', 'holding snapped the ink to a circle');
    const result = seconds();
    await pauseUntil(result + 0.32);
    caption('Clean shape');
    return finish(controls, result);
  },
};

const handwriting = {
  async prepare(session) {
    await prepareNotebook(session, { strokes: word.map((line) => line.map(enlarge)), tool: 'Lasso (L)' });
    await session.ed(() => {
      // The public To text action runs normally, with a deterministic response to the recognizer IPC.
      window.__testApi.stub('ink:google', (_strokes, { pre }) => ({ text: pre ? '' : 'Notes' }));
    });
  },
  async play(controls) {
    const { win, ed, click, caption, pauseUntil, seconds } = controls;
    await circleInk(controls, 1.5);
    caption('Choose To text');
    await pauseUntil(seconds() + 0.43);
    await click(win.locator('.chip').getByText('To text', { exact: true }));
    await win.locator('.textbox', { hasText: /^Notes$/ }).waitFor({ timeout: 5000 });
    assert.equal((await ed(activePage)).strokes.length, 0, 'the converted ink was replaced by a text box');
    const result = seconds();
    await pauseUntil(result + 0.22);
    caption('Now it is editable');
    return finish(controls, result);
  },
};

const ocr = {
  async prepare({ win, ed, tmp }) {
    const file = path.join(tmp, 'Sample scan.pdf');
    await writeScannedPdf(ed, file, ['The tenant pays the deposit for the flat', 'in three equal parts by the end of the month.']);
    await ed(async (file) => {
      // Keep indexing real but reserve recognition for the manual button.
      window.__testApi.stub('ocr:status', () => new Promise(() => {}));
      const [rel] = await window.api.importFiles('', [file]);
      await window.__app.openNotebook(rel);
      window.__app.active.searchPanel.open();
      window.__app.active.viewer.fitWidth();
    }, file);
    await win.getByRole('button', { name: 'Recognize text (OCR)', exact: true }).waitFor({ timeout: 10000 });
    await ed(() => window.__testApi.unstub('ocr:status'));
    await hideTransientUi(win);
  },
  async play(controls) {
    const { win, hover, click, caption, pauseUntil, seconds } = controls;
    const recognize = win.getByRole('button', { name: 'Recognize text (OCR)', exact: true });
    const box = await recognize.boundingBox();
    await pauseUntil(0.52);
    await hover([box.x + box.width / 2, box.y + box.height / 2]);
    caption('Recognize the scan');
    await pauseUntil(1.05);
    await click(recognize);
    const started = seconds();
    await win.waitForFunction(() => /deposit/.test(window.__app.active.doc.textIndexes.main?.pages[1] || ''),
      null, { timeout: 30000 });
    const cut = waitingCut(started, seconds());
    caption('Search for a word');
    const search = win.getByPlaceholder('Search text in this notebook');
    await click(search);
    await search.pressSequentially('deposit', { delay: 33 });
    const result = win.locator('.search-results .result').first();
    await click(result);
    assert.match(await result.textContent(), /deposit/);
    return finish(controls, seconds(), cut);
  },
};

const richPaste = {
  prepare: (session) => prepareNotebook(session, { tool: 'Select & move (V)' }),
  async play(controls) {
    const { win, ed, hover, drag, caption, pauseUntil, seconds } = controls;
    const onPage = await pageTransform(ed);
    const destination = onPage([204, 148]);
    await pauseUntil(0.55);
    await hover(destination);
    caption('Paste with Ctrl+V');
    await pauseUntil(1.1);
    await drag([destination]);
    await ed(() => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '# Area of a circle\n- **Radius**: $r$\n\n$$A = \\pi r^2$$');
      window.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    });
    const box = win.locator('.textbox', { hasText: 'Area of a circle' });
    await box.locator('.katex-html').first().waitFor({ timeout: 5000 });
    assert.equal(await box.locator('b').filter({ hasText: /^Radius$/ }).count(), 1);
    const result = seconds();
    await pauseUntil(result + 0.37);
    caption('Formatting and formula kept');
    return finish(controls, result);
  },
};

const background = {
  async prepare(session) {
    await prepareNotebook(session, { tool: 'Select & move (V)' });
    await session.ed(async () => {
      const editor = window.__app.active;
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 360;
      const g = canvas.getContext('2d');
      const backdrop = g.createLinearGradient(0, 0, 450, 380);
      backdrop.addColorStop(0, '#b9dbe9');
      backdrop.addColorStop(1, '#5e8eb0');
      g.fillStyle = backdrop;
      g.fillRect(0, 0, 480, 360);
      g.fillStyle = '#42688360';
      g.beginPath();
      g.ellipse(255, 302, 122, 18, 0, 0, Math.PI * 2);
      g.fill();
      const peel = g.createRadialGradient(195, 141, 15, 243, 197, 108);
      peel.addColorStop(0, '#ffcb63');
      peel.addColorStop(0.58, '#f78b2b');
      peel.addColorStop(1, '#bc4e15');
      g.fillStyle = peel;
      g.beginPath();
      g.ellipse(243, 201, 111, 101, -0.07, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#48783b';
      g.beginPath();
      g.moveTo(238, 109);
      g.quadraticCurveTo(259, 62, 321, 78);
      g.quadraticCurveTo(293, 120, 238, 109);
      g.fill();
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const src = await window.api.writeAsset(editor.rel, new Uint8Array(await blob.arrayBuffer()), 'png');
      const page = editor.pages[0];
      editor.setPageData(page.id, { ...editor.pageData(page.id), items: [
        { id: 'demo-picture', type: 'img', x: 148, y: 87, w: 240, h: 180, src },
      ] });
    });
    await session.win.locator('.item[data-id="demo-picture"] img').waitFor();
  },
  async play(controls) {
    const { win, ed, drag, hover, click, caption, pauseUntil, seconds } = controls;
    const onPage = await pageTransform(ed);
    const point = onPage([269, 179]);
    const before = (await ed(activePage)).items[0].src;
    await pauseUntil(0.52);
    await hover(point);
    caption('Select the picture');
    await pauseUntil(0.87);
    await drag([point]);
    const button = win.getByRole('button', { name: 'Remove background', exact: true });
    await pauseUntil(1.45);
    caption('Remove background');
    await click(button);
    const started = seconds();
    await win.waitForFunction((before) => {
      const editor = window.__app.active;
      return editor.pageData(editor.pages[0].id).items[0].src !== before;
    }, before, { timeout: 35000 });
    const result = seconds();
    const cut = waitingCut(started, result);
    const pixels = await ed(async () => {
      // the library protocol taints a canvas, so decode the fetched bytes instead
      const img = document.querySelector('.item[data-id="demo-picture"] img');
      const bitmap = await createImageBitmap(await (await fetch(img.src)).blob());
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return [ctx.getImageData(5, 5, 1, 1).data[3], ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[3]];
    });
    assert.ok(pixels[0] < 30 && pixels[1] > 170, 'the model left the subject and cleared the background');
    await pauseUntil(result + 0.34);
    caption('Keep the subject');
    return finish(controls, result, cut);
  },
};

// What the fake AI writes from the study material below (its image block gets the diagram).
const osmosisNotes = [
  { type: 'heading', level: 1, text: 'Osmosis' },
  { type: 'definition', term: 'Osmosis', text: 'water crosses a partially permeable membrane from a dilute to a more concentrated solution.' },
  { type: 'heading', level: 2, text: 'It speeds up with' },
  { type: 'list', items: ['a higher temperature', 'a steeper concentration gradient', 'a larger surface area'] },
  { type: 'image', size: 'small', caption: 'Water moves to the concentrated side' },
];

// Runs in the renderer: two screenshots of text and a diagram, as base64 PNG.
function osmosisPictures() {
  const make = (w, h, draw) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    draw(g);
    return canvas.toDataURL('image/png').split(',')[1];
  };
  const write = (g, rows) => rows.forEach(([text, font, y, x = 24]) => {
    g.font = font;
    g.fillStyle = '#23272f';
    g.fillText(text, x, y);
  });
  const body = '20px Georgia, serif';
  const definition = make(440, 170, (g) => write(g, [
    ['Osmosis', '700 27px Georgia, serif', 44],
    ['The movement of water across a partially', body, 82],
    ['permeable membrane, from a dilute solution', body, 113],
    ['to a more concentrated one.', body, 144],
  ]));
  const list = make(440, 170, (g) => write(g, [
    ['The rate of osmosis rises with:', '700 22px Georgia, serif', 42],
    ['•  a higher temperature', body, 80, 34],
    ['•  a steeper concentration gradient', body, 111, 34],
    ['•  a larger surface area', body, 142, 34],
  ]));
  const diagram = make(300, 170, (g) => {
    const side = (x, fill, dots) => {
      g.fillStyle = fill;
      g.beginPath();
      g.roundRect(x, 46, 118, 92, 10);
      g.fill();
      g.fillStyle = '#2f6fb3';
      for (let i = 0; i < dots; i++) {
        g.beginPath();
        g.arc(x + 16 + (i * 37) % 88, 60 + (i * 23) % 66, 4, 0, Math.PI * 2);
        g.fill();
      }
    };
    side(24, '#dcecf8', 5);
    side(158, '#b9d4ee', 17);
    g.strokeStyle = '#4b5563';
    g.lineWidth = 3;
    g.setLineDash([7, 6]);
    g.beginPath();
    g.moveTo(150, 38);
    g.lineTo(150, 146);
    g.stroke();
    g.setLineDash([]);
    g.strokeStyle = g.fillStyle = '#d9480f';
    g.beginPath();
    g.moveTo(96, 26);
    g.lineTo(196, 26);
    g.stroke();
    g.beginPath();
    g.moveTo(206, 26);
    g.lineTo(192, 18);
    g.lineTo(192, 34);
    g.fill();
    g.font = '600 14px "Segoe UI", sans-serif';
    g.fillText('water', 128, 18);
    g.fillStyle = '#23272f';
    g.fillText('dilute', 62, 160);
    g.fillText('concentrated', 174, 160);
  });
  return { definition, list, diagram };
}

const rectOf = ({ x, y, width, height }) => ({ x, y, w: width, h: height });
const grow = ({ x, y, w, h }, by) => ({ x: x - by, y: y - by, w: w + 2 * by, h: h + 2 * by });

const studyRoles = {
  async env(tmp) {
    const notes = path.join(tmp, 'study-notes.json');
    await fs.writeFile(notes, JSON.stringify(osmosisNotes));
    const fake = path.join(root, 'test/e2e/fixtures/fake-claude.js');
    let bin = fake;
    if (process.platform === 'win32') {
      bin = path.join(tmp, 'fake-claude.cmd');
      await fs.writeFile(bin, '@"' + process.execPath + '" "' + fake + '" %*\r\n');
    }
    return {
      STUDYNOTES_MCP_PIPE: process.platform === 'win32' ? `\\\\.\\pipe\\sn-guide-${process.pid}` : path.join(tmp, 'mcp.sock'),
      STUDYNOTES_MCP_NO_LAUNCH: '1', STUDYNOTES_CLAUDE_BIN: bin, STUDYNOTES_FAKE_STUDY_NOTES: notes,
    };
  },
  async prepare({ win, ed }) {
    const pictures = await ed(osmosisPictures);
    await ed(async () => {
      const app = window.__app;
      // The AI path shows the Picture/Text switches; the page thumbnails would give the notes away early.
      Object.assign(app.settings, { ai: { enabled: true, via: 'claudecode' }, sidebarHidden: true });
      await app.openNotebook(await window.api.createNotebook('', { title: 'Biology', paper: 'lined', pageCount: 1 }));
    });
    await win.getByRole('button', { name: 'Select & move (V)', exact: true }).click();
    await ed(async (pictures) => {
      const app = window.__app;
      const rel = app.active.rel;
      const source = { app: 'Chrome', title: 'Osmosis – Biology revision', url: null, count: 1 };
      const picture = (id, at, name, width, height) => ({
        ...source, id, kind: 'region', at, text: null, image: { hash: name.padEnd(20, '0'), width, height },
      });
      app.reviewStudy({
        topic: 'Biology', prompt: '', rel, summary: { minutes: 12 },
        items: [
          picture('c1', 1000, 'definition', 440, 170),
          picture('c2', 2000, 'list', 440, 170),
          picture('c3', 3000, 'diagram', 300, 170),
          { ...source, id: 'c4', kind: 'text', at: 4000, text: 'Plant cells take in water by osmosis until the cell wall stops them.', image: null },
        ],
        images: Object.fromEntries(Object.entries(pictures).map(([name, data]) => [name.padEnd(20, '0'), data])),
      });
    }, pictures);
    await win.waitForFunction(() => document.querySelectorAll('.study-item.pic img').length === 3
      && [...document.querySelectorAll('.study-item.pic img')].every((img) => img.complete && img.naturalWidth));
    await hideTransientUi(win);
  },
  async play(controls) {
    const { win, ed, hover, click, caption, pauseUntil, seconds } = controls;
    const review = win.locator('.study-review');
    const tile = (id) => review.locator(`.study-item.pic[data-id="${id}"]`);
    const toggle = (id) => tile(id).locator('.study-role');
    const first = await toggle('c1').boundingBox();
    await pauseUntil(0.45);
    await hover([first.x + first.width / 2, first.y + 60]);
    caption('Mark text pictures');
    await pauseUntil(0.95);
    await click(toggle('c1'));
    await pauseUntil(1.4);
    await click(toggle('c2'));
    const roles = await review.locator('.study-item.pic').evaluateAll((tiles) => tiles.map((el) => el.dataset.role));
    assert.deepEqual(roles, ['text', 'text', 'picture'], 'the two text screenshots are marked as text');
    await pauseUntil(1.75);
    const tilesAt = seconds();
    const tiles = {};
    for (const id of ['c1', 'c2', 'c3']) tiles[id] = rectOf(await tile(id).boundingBox());
    // The notes stay hidden until the flights below land on them; the rest fades in.
    await win.addStyleTag({ content: '.textbox-wrap, .img-item { opacity: 0 }' });
    const reveal = await win.addStyleTag({ content: '/* revealed notes */\n' });
    const show = (ids, fade = false) => reveal.evaluate((style, [ids, fade]) => {
      style.textContent += ids.map((id) => `[data-id="${id}"]`).join(',') + ` { opacity: 1${fade ? '; transition: opacity .3s' : ''} }\n`;
    }, [ids, fade]);
    await pauseUntil(1.9);
    await click(win.locator('.modal').getByRole('button', { name: 'Claude writes the notes' }));
    const clicked = seconds();
    caption('');
    await hover([470, 600]);
    await win.waitForFunction(() => {
      const editor = window.__app.active;
      const msgs = document.querySelectorAll('.chat-msg.assistant');
      return editor.pages.length === 2 && /Wrote 5 block/.test(msgs[msgs.length - 1]?.textContent || '')
        && [...document.querySelectorAll('.img-item img')].every((img) => img.complete && img.naturalWidth);
    }, null, { timeout: 30000 });
    await delay(450);
    const notes = await ed(() => {
      const editor = window.__app.active;
      const data = editor.pageData(editor.pages[1].id);
      const ids = (re) => data.texts.filter(({ text }) => re.test(text)).map(({ id }) => id);
      const area = (list) => {
        const boxes = list.map((id) => {
          const el = document.querySelector(`.textbox-wrap[data-id="${id}"] .textbox, .img-item[data-id="${id}"]`);
          if (el.classList.contains('img-item')) return el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getBoundingClientRect();
        });
        const left = Math.min(...boxes.map((b) => b.left)), top = Math.min(...boxes.map((b) => b.top));
        return { x: left, y: top, w: Math.max(...boxes.map((b) => b.right)) - left, h: Math.max(...boxes.map((b) => b.bottom)) - top };
      };
      const picture = data.items.find((item) => item.type === 'img').id;
      const definition = ids(/partially permeable/), list = ids(/^•/), captionIds = ids(/concentrated side/);
      const rest = data.texts.map(({ id }) => id).filter((id) => ![...definition, ...list, ...captionIds].includes(id));
      const chat = document.querySelector('.chat-msgs').getBoundingClientRect();
      return {
        definition, list, rest, picture: [picture, ...captionIds],
        areas: { definition: area(definition), list: area(list), picture: area([picture]) },
        chat: { x: chat.left, y: chat.top, w: chat.width, h: chat.height },
      };
    });
    assert.equal(notes.definition.length, 1, 'the fake AI wrote the definition as typed text');
    assert.equal(notes.list.length, 3, 'the fake AI wrote the list as typed text');
    const ready = seconds();
    const cut = waitingCut(clicked, ready);
    const start = ready + 0.1;
    const reading = start + 1;
    // The landing snapshots are cut from the finished page.
    const finalAt = reading + 2.3;
    // A card lifts off its tile, travels through the given stops, lands, holds and fades into the page.
    const flight = (id, t0, stops, target, extra) => ({
      image: { at: tilesAt, ...tiles[id] },
      swap: { at: finalAt, ...target, from: t0 + stops.at(-1).time - 0.4, to: t0 + stops.at(-1).time - 0.05 },
      keys: [
        { time: t0, ...tiles[id], opacity: 0 }, { time: t0 + 0.1, ...tiles[id] },
        ...stops.map(({ time, ...rect }) => ({ time: t0 + time, ...rect })),
        { time: t0 + stops.at(-1).time + 0.1, ...target }, { time: t0 + stops.at(-1).time + 0.25, ...target, opacity: 0 },
      ],
      ...extra,
    });

    // The picture glides straight onto the page.
    caption('Pictures go straight in');
    const flights = [flight('c3', start, [{ time: 0.85, ...notes.areas.picture }], notes.areas.picture, { lift: 70 })];
    // Text pictures go into the chat, are read there and come back as typed text.
    const w = Math.min(150, notes.chat.w / 2 - 24), h = w * tiles.c1.h / tiles.c1.w;
    ['c1', 'c2'].forEach((id, i) => {
      const t0 = reading + i * 0.12;
      const into = { x: notes.chat.x + notes.chat.w / 2 - w - 8 + i * (w + 16), y: notes.chat.y + notes.chat.h * 0.42, w, h };
      const target = grow(notes.areas[i ? 'list' : 'definition'], 5);
      flights.push(flight(id, t0, [{ time: 0.55, ...into }, { time: 1.2, ...into }, { time: 1.8, ...target }], target,
        { lift: 55, shimmer: { from: t0 + 0.55, to: t0 + 1.2, label: 'Reading' } }));
    });
    await pauseUntil(start + 0.85);
    await show(notes.picture);
    await pauseUntil(reading);
    caption('Text pictures become text');
    await pauseUntil(reading + 1.8);
    await show(notes.definition);
    await pauseUntil(reading + 1.92);
    await show(notes.list);
    await show(notes.rest, true);
    const duration = finalAt + 0.75;
    await pauseUntil(duration - 0.6);
    caption('');
    return {
      duration, loopFade: 0.33, cut, flights,
      camera: [
        { time: 0, zoom: 1 }, { time: 0.25, zoom: 1 }, { time: 0.95, zoom: 1.4 },
        { time: 1.55, zoom: 1.4 }, { time: 2.1, zoom: 1 },
      ],
    };
  },
};

module.exports = {
  'scribble-erase': scribble, lasso, shapes, handwriting,
  'recognize-text': ocr, 'rich-paste': richPaste, bgRemove: background, 'study-roles': studyRoles,
};
