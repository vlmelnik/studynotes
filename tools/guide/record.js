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

    const move = async (x, y) => {
      await win.mouse.move(x, y);
      events.push({ time: seconds(), x, y });
    };
    const stroke = async ([first, ...rest], pace) => {
      await move(...first);
      await win.mouse.down();
      events.push({ ...events.at(-1), time: seconds(), click: true });
      for (const point of rest) {
        await delay(pace);
        await move(...point);
      }
      await win.mouse.up();
    };
    const caption = (text) => captions.push({ time: seconds(), text });
    const pauseUntil = (time) => delay(Math.max(0, (time - seconds()) * 1000));
    const camera = await scene.play({ win, ed, stroke, caption, pauseUntil, seconds });
    const duration = Math.max(6.8, seconds() + 1.15);
    assert.ok(duration < 7.8, 'scene exceeded the 8-second clip budget');
    await pauseUntil(duration + 0.3);
    const saved = win.video().saveAs(path.join(tmp, 'raw.webm'));
    await app.close();
    await saved;
    return { events, captions, camera, duration };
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

const scribble = {
  async prepare({ win, ed }) {
    await ed(async () => {
      const { __app: app, api } = window;
      const rel = await api.createNotebook('', { title: 'Sample notes', paper: 'blank', pageCount: 1 });
      await app.openNotebook(rel);
      Object.assign(app.settings, { mouseDraws: true, scribbleErase: true, shapeHold: false, smoothInk: false });
      app.active.viewer.setZoom(1.16);
      app.active.viewer.scrollToPage(0);
    });
    await win.getByRole('button', { name: 'Pen (P)', exact: true }).click();
    await win.waitForFunction(() => window.__app.active?.viewer?.views.size);
    await win.addStyleTag({ content: '.toast-host, .page-badge, .zoom-pill { visibility: hidden }' });
  },
  async play({ ed, stroke, caption, pauseUntil, seconds }) {
    const { left, top, zoom } = await ed(() => {
      const viewer = window.__app.active.viewer;
      const { left, top } = viewer.pageClientRect(0);
      return { left, top, zoom: viewer.zoom };
    });
    const paperStroke = (points, pace = 28) => stroke(points.map(([x, y]) =>
      [left + x * zoom, top + y * zoom]), pace);
    const count = () => ed(() => {
      const editor = window.__app.active;
      return editor.pageData(editor.pages[0].id).strokes.length;
    });
    const word = [
      [[218, 164], [217, 175], [217, 185], [216, 196], [216, 205]],
      [[243, 163], [242, 174], [242, 186], [242, 196], [244, 205]],
      [[217, 185], [225, 184], [233, 184], [242, 184]],
      [[260, 182], [259, 191], [259, 200], [262, 205], [269, 204]],
      [[260, 168], [261, 169], [260, 169]],
    ];

    await pauseUntil(0.65);
    caption('Write a word');
    await pauseUntil(0.95);
    for (const points of word) {
      await paperStroke(points);
      await delay(70);
    }
    assert.equal(await count(), word.length, 'the pen wrote the word');
    await pauseUntil(2.85);
    caption('Scribble over it');
    await pauseUntil(3.12);
    await paperStroke(Array.from({ length: 16 }, (_, i) =>
      [209 + i * 4.5, i % 2 ? 209 : 160]), 39);
    assert.equal(await count(), 0, 'scribbling erased every stroke in the word');
    const result = seconds();
    await delay(150);
    caption('Ink erased');
    await pauseUntil(result + 1.55);
    caption('');
    return [
      { time: 0, zoom: 1 },
      { time: 0.22, zoom: 1 },
      { time: 1.12, zoom: 1.75 },
      { time: result + 0.45, zoom: 1.75 },
      { time: result + 1.7, zoom: 1 },
    ];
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
