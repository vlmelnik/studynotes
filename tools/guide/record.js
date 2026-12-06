/* Capture a real app scene with Playwright, then composite its timeline off-screen.
   Run npm run build and npx playwright-core install ffmpeg, then node tools/guide/record.js.
   If a full FFmpeg is already available on PATH (or via FFMPEG), also write an MP4. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { launch, root } = require('../../test/e2e/harness/app');
const { isScribble } = require('../../src/shared/geometry');

const viewport = { width: 1000, height: 640 };
const env = { STUDYNOTES_E2E_OFFSCREEN: '1' };

async function assertOffscreen(app) {
  assert.ok(await app.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows().every((window) => {
      const bounds = window.getBounds();
      return screen.getAllDisplays().every(({ bounds: display }) => bounds.x + bounds.width < display.x);
    })), 'the recording windows must stay outside the desktop');
}

async function capture(tmp, scene) {
  const { app, win, ed } = await launch({ tmp, viewport, recordVideo: { dir: tmp, size: viewport, fps: 30 }, env });
  try {
    await assertOffscreen(app);
    await scene.prepare({ win, ed });
    const cdp = await win.context().newCDPSession(win);
    await delay(350);
    const events = [];
    const captions = [];
    await win.evaluate(() => {
      // The compositor finds this sync mark in the video and crops it out.
      const mark = document.createElement('span');
      mark.style.cssText = 'position:fixed;bottom:0;left:0;z-index:9999;width:10px;height:10px;background:#ff00ff;pointer-events:none';
      document.body.append(mark);
    });
    const start = performance.now();
    const seconds = () => (performance.now() - start) / 1000;

    const input = async (type, [x, y, force], drawing, click = false) => {
      await cdp.send('Input.dispatchMouseEvent', {
        type, x, y, force: drawing ? force : 0, pointerType: 'pen',
        button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: drawing ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1,
      });
      events.push({ time: seconds(), x, y, drawing, click });
    };
    const hover = (point) => input('mouseMoved', point, false);
    const stroke = async (points) => {
      await input('mousePressed', points[0], true, true);
      for (const point of points.slice(1)) {
        await delay(point[3]);
        await input('mouseMoved', point, true);
      }
      await input('mouseReleased', points.at(-1), false);
    };
    const caption = (text) => captions.push({ time: seconds(), text });
    const pauseUntil = (time) => delay(Math.max(0, (time - seconds()) * 1000));
    const { camera, duration, loopFade } = await scene.play({ win, ed, hover, stroke, caption, pauseUntil, seconds });
    assert.ok(duration < 7.8, 'scene exceeded the 8-second clip budget');
    await pauseUntil(duration + 0.3);
    const saved = win.video().saveAs(path.join(tmp, 'raw.webm'));
    await app.close();
    await saved;
    return { events, captions, camera, duration, loopFade };
  } finally {
    await app.close();
  }
}

async function composite(tmp, timeline) {
  for (const file of ['render.html', 'render.js']) {
    await fs.copyFile(path.join(__dirname, file), path.join(tmp, file));
  }
  const { app } = await launch({
    tmp: path.join(tmp, 'compositor'), env,
    args: ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
  });
  try {
    const next = app.waitForEvent('window');
    await app.evaluate(async ({ BrowserWindow }, file) => {
      const window = new BrowserWindow({
        width: 1280, height: 800, show: false,
        webPreferences: { backgroundThrottling: false },
      });
      // Keep a reference while the renderer is generating the video.
      globalThis.guideCompositor = window;
      await window.loadFile(file);
    }, path.join(tmp, 'render.html'));
    const page = await next;
    await assertOffscreen(app);
    await app.evaluate(() => globalThis.guideCompositor.showInactive());
    await assertOffscreen(app);
    return Buffer.from(await page.evaluate(async (timeline) => {
      const blob = await window.renderGuide(timeline);
      return Array.from(new Uint8Array(await blob.arrayBuffer()));
    }, timeline));
  } finally {
    await app.close();
  }
}

// Hand-drawn centre lines for "Notes". The letters have individual baselines and slant.
const word = [
  [[192, 197], [194, 187], [197, 175], [199, 164], [201, 156], [203, 158], [205, 166], [209, 175], [214, 185], [219, 194], [222, 195], [224, 185], [226, 172], [230, 160], [233, 156]],
  [[252, 177], [248, 174], [243, 175], [239, 179], [236, 185], [236, 191], [239, 196], [245, 196], [250, 192], [253, 186], [254, 179], [252, 177], [250, 180], [255, 183], [261, 181]],
  [[278, 158], [274, 166], [271, 174], [268, 183], [267, 190], [268, 195], [272, 198], [278, 197], [284, 192]],
  [[262, 175], [270, 174], [279, 174], [286, 172]],
  [[284, 189], [290, 188], [296, 184], [300, 180], [300, 177], [297, 175], [292, 176], [287, 180], [284, 186], [285, 193], [290, 197], [297, 197], [304, 194], [309, 189]],
  [[330, 176], [325, 174], [320, 175], [316, 178], [314, 182], [317, 185], [324, 187], [327, 191], [325, 195], [320, 198], [314, 199], [309, 197], [307, 194], [314, 193], [324, 194], [334, 192], [340, 188]],
];

function hatchPoints() {
  // Keep the turns sharp enough for the detector, but vary slope, length, pressure and timing.
  const turns = [
    [177, 152], [234, 205], [194, 154], [250, 199], [211, 146],
    [279, 207], [238, 153], [293, 199], [251, 150], [317, 206],
    [281, 156], [339, 203], [297, 149], [355, 197], [320, 153], [372, 191],
  ];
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

const scribble = {
  async prepare({ win, ed }) {
    await ed(async (word) => {
      const { __app: app, api } = window;
      const rel = await api.createNotebook('', { title: 'Sample notes', paper: 'blank', pageCount: 1 });
      await app.openNotebook(rel);
      Object.assign(app.settings, { mouseDraws: true, scribbleErase: true, shapeHold: false, smoothInk: false });
      const editor = app.active;
      const page = editor.pages[0];
      const strokes = word.map((line, i) => ({
        id: 'demo-ink-' + i, t: 'pen', c: '#203d62', s: 3.7, pf: 1, sp: 1,
        p: line.flatMap(([x, y], j) => [x, y, 0.52 + 0.16 * Math.sin(j * 0.7 + i) - 0.19 * (j === 0 || j === line.length - 1)]),
      }));
      editor.setPageData(page.id, { ...editor.pageData(page.id), strokes });
      editor.viewer.setZoom(1.16);
      editor.viewer.scrollToPage(0);
    }, word);
    await win.getByRole('button', { name: 'Pen (P)', exact: true }).click();
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size);
    await win.addStyleTag({ content: '.toast-host, .page-badge, .zoom-pill { visibility: hidden }' });
  },
  async play({ ed, hover, stroke, caption, pauseUntil, seconds }) {
    const { left, top, zoom } = await ed(() => {
      const viewer = window.__app.active.viewer;
      const { left, top } = viewer.pageClientRect(0);
      return { left, top, zoom: viewer.zoom };
    });
    const onPage = ([x, y, ...rest]) => [left + x * zoom, top + y * zoom, ...rest];
    const count = () => ed(() => {
      const editor = window.__app.active;
      return editor.pageData(editor.pages[0].id).strokes.length;
    });
    assert.equal(await count(), word.length, 'the opening page contains the handwritten word');
    const hatch = hatchPoints().map(onPage);
    await pauseUntil(0.50);
    await hover(onPage([151, 129]));
    await pauseUntil(0.83);
    await hover(onPage([164, 139]));
    caption('Scribble over it');
    await pauseUntil(1.12);
    await hover(hatch[0]);
    await pauseUntil(1.26);
    await stroke(hatch);
    assert.equal(await count(), 0, 'scribbling erased every stroke in the word');
    const result = seconds();
    await pauseUntil(result + 0.42);
    caption('Ink erased');
    const duration = Math.max(5.15, result + 1.95);
    await pauseUntil(duration - 0.65);
    caption('');
    return {
      duration, loopFade: 0.33,
      camera: [
        { time: 0, zoom: 1 },
        { time: 0.24, zoom: 1 },
        { time: 1.18, zoom: 1.5 },
        { time: result + 0.28, zoom: 1.5 },
        { time: result + 1.21, zoom: 1 },
      ],
    };
  },
};

function ffmpeg(args) {
  const command = process.env.FFMPEG || 'ffmpeg';
  const result = spawnSync(command, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
  if (result.error?.code === 'ENOENT') return false;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return true;
}

(async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-guide-record-'));
  try {
    const timeline = await capture(tmp, scribble);
    let bytes = await composite(tmp, timeline);
    const encoded = path.join(tmp, 'composited.webm');
    const constantRate = path.join(tmp, '30fps.webm');
    await fs.writeFile(encoded, bytes);
    const hasFfmpeg = ffmpeg(['-i', encoded, '-an', '-vf', 'fps=30',
      '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '20', '-cpu-used', '4', constantRate]);
    if (hasFfmpeg) bytes = await fs.readFile(constantRate);
    assert.ok(bytes.length > 0 && bytes.length <= 1_500_000, 'sample exceeds 1.5 MB');
    const media = path.join(root, 'docs/guide/media');
    const samples = path.join(root, 'dev-notes/guide-sample');
    for (const folder of [media, samples]) await fs.mkdir(folder, { recursive: true });
    const webm = path.join(samples, 'scribble-erase.webm');
    await fs.writeFile(webm, bytes);
    await fs.copyFile(webm, path.join(media, 'scribble-erase.webm'));
    const mp4 = path.join(samples, 'scribble-erase.mp4');
    console.log(`${webm} (${bytes.length} bytes, ${timeline.duration.toFixed(2)} s)`);
    if (hasFfmpeg && ffmpeg(['-i', webm, '-an', '-c:v', 'libx264',
      '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4])) console.log(mp4);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
