/* Capture a real app scene with Playwright, then composite its timeline off-screen.
   Run npm run build and npx playwright-core install ffmpeg, then node tools/guide/record.js.
   If a full FFmpeg is already available on PATH (or via FFMPEG), also write an MP4. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { launch, root } = require('../../test/e2e/harness/app');
const scenes = require('./scenes');

const viewport = { width: 1000, height: 640 };
const env = { STUDYNOTES_E2E_OFFSCREEN: '1' };

async function waitForElectronExit() {
  const active = () => process.platform === 'win32'
    ? /^"electron\.exe",/im.test(execFileSync('tasklist', ['/FI', 'IMAGENAME eq electron.exe', '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true }))
    : /^electron$/im.test(execFileSync('ps', ['-eo', 'comm='], { encoding: 'utf8' }));
  if (!active()) return;
  console.log('Waiting for Electron to exit before opening the recorder.');
  do { await delay(4000); } while (active());
}

async function assertOffscreen(app) {
  assert.ok(await app.evaluate(({ BrowserWindow, screen }) =>
    BrowserWindow.getAllWindows().every((window) => {
      const bounds = window.getBounds();
      return screen.getAllDisplays().every(({ bounds: display }) => bounds.x + bounds.width < display.x);
    })), 'the recording windows must stay outside the desktop');
}

async function capture(tmp, scene) {
  await waitForElectronExit();
  // A scene may add environment variables, such as a fake AI, that it prepares in tmp.
  const sceneEnv = scene.env ? await scene.env(tmp) : {};
  const { app, win, ed } = await launch({ tmp, viewport, recordVideo: { dir: tmp, size: viewport, fps: 30 }, env: { ...env, ...sceneEnv } });
  try {
    await assertOffscreen(app);
    await scene.prepare({ win, ed, tmp });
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

    const input = async (type, [x, y, force], { pressed = false, pen = false, click = false } = {}) => {
      if (pen) {
        await cdp.send('Input.dispatchMouseEvent', {
          type, x, y, force: pressed ? (force ?? 0.5) : 0, pointerType: 'pen',
          button: type === 'mouseMoved' ? 'none' : 'left',
          buttons: pressed ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1,
        });
      } else if (type === 'mouseMoved') {
        await win.mouse.move(x, y);
      } else if (type === 'mousePressed') {
        await win.mouse.move(x, y);
        await win.mouse.down();
      } else {
        await win.mouse.up();
      }
      events.push({ time: seconds(), x, y, drawing: pen && pressed, click });
    };
    const hover = (point, pen = false) => input('mouseMoved', point, { pen });
    const drag = async (points, { pen = false, hold } = {}) => {
      await input('mousePressed', points[0], { pressed: true, pen, click: true });
      for (const point of points.slice(1)) {
        await delay(point[3] ?? 9);
        await input('mouseMoved', point, { pressed: true, pen });
      }
      if (hold) {
        hold.before();
        await delay(hold.ms);
      }
      await input('mouseReleased', points.at(-1), { pen });
    };
    const click = async (target) => {
      await target.waitFor({ timeout: 5000 });
      const { x, y, width, height } = await target.boundingBox();
      const point = [x + width / 2, y + height / 2];
      await hover(point);
      await delay(190);
      await drag([point]);
    };
    const stroke = (points, hold) => drag(points, { pen: true, hold });
    const caption = (text) => captions.push({ time: seconds(), text });
    const pauseUntil = (time) => delay(Math.max(0, (time - seconds()) * 1000));
    const { camera, duration, loopFade, cut, flights = [] } = await scene.play({ win, ed, hover, click, drag, stroke, caption, pauseUntil, seconds });
    const length = duration - (cut ? cut.to - cut.from : 0);
    assert.ok(length >= 4.8 && length < 7.8, 'scene fell outside the clip duration budget');
    await pauseUntil(duration + 0.3);
    const saved = win.video().saveAs(path.join(tmp, 'raw.webm'));
    await app.close();
    await saved;
    return { events, captions, camera, duration, loopFade, cut, flights, length };
  } finally {
    await app.close();
  }
}

async function composite(tmp, timeline) {
  for (const file of ['render.html', 'render.js']) {
    await fs.copyFile(path.join(__dirname, file), path.join(tmp, file));
  }
  await waitForElectronExit();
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

function ffmpeg(args) {
  const command = process.env.FFMPEG || 'ffmpeg';
  const result = spawnSync(command, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
  if (result.error?.code === 'ENOENT') return false;
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return true;
}

async function record(id) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-guide-record-'));
  try {
    const timeline = await capture(tmp, scenes[id]);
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
    const webm = path.join(samples, id + '.webm');
    await fs.writeFile(webm, bytes);
    await fs.copyFile(webm, path.join(media, id + '.webm'));
    const mp4 = path.join(samples, id + '.mp4');
    console.log(`${webm} (${bytes.length} bytes, ${timeline.length.toFixed(2)} s)`);
    if (hasFfmpeg && ffmpeg(['-i', webm, '-an', '-c:v', 'libx264',
      '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4])) console.log(mp4);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

(async () => {
  const ids = process.argv.slice(2);
  for (const id of ids.length ? ids : Object.keys(scenes)) {
    assert.ok(Object.hasOwn(scenes, id), 'Unknown guide scene: ' + id);
    await record(id);
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
