// Starts the app for a suite with Playwright: the real Electron app, or the web
// build in headless Chromium with STUDYNOTES_HOST=web (harness/web.js).
// STUDYNOTES_EXE runs a packaged build instead of the dev sources.
const path = require('path');
const { errors: sharedErrors, skip } = require('./report');
const { WEB_SUITES } = require('../web-suites');

const root = path.join(__dirname, '..', '..', '..');
const WEB = process.env.STUDYNOTES_HOST === 'web';

// A suite about the desktop only is skipped as a whole on the web host, with its reason.
if (WEB && require.main && path.dirname(__filename) !== path.dirname(require.main.filename)) {
  const suite = path.relative(path.join(__dirname, '..'), require.main.filename).split(path.sep).join('/').replace(/\.js$/, '');
  const reason = WEB_SUITES[suite];
  if (typeof reason === 'string') {
    skip(suite, reason);
    console.log('0/0 checks passed, 1 skipped');
    process.exit(0);
  }
}

/**
 * Guards a part of a suite that the web build cannot run: true on the desktop;
 * on the web host it reports SKIP with the reason and returns false.
 */
function onDesktop(name, reason) {
  if (!WEB) return true;
  skip(name, reason);
  return false;
}

// What a suite does outside the page, for the Electron app. harness/web.js has
// the same methods for the browser.
function desktopHost(app, libDir) {
  const fs = require('fs');
  return {
    /** The library as files in the library folder: already there on the desktop. */
    syncDisk: async () => {},
    /** Puts a file into the library behind the app's back (another program, a sync client). */
    writeLibraryFile: async (file, data) => fs.writeFileSync(path.join(libDir, file), data),
    // Electron 44+: async ClipboardItem API
    clipboardWrite: (data) => app.evaluate(async ({ clipboard, ClipboardItem }, d) => {
      const map = {};
      for (const [k, v] of Object.entries(d)) map[k] = k.startsWith('image/') ? new Blob([Uint8Array.from(atob(v), (c) => c.charCodeAt(0))], { type: k }) : v;
      await clipboard.write([new ClipboardItem(map)]);
    }, data),
    clipboardRead: () => app.evaluate(async (electron) => {
      const [item] = await electron.clipboard.read();
      const get = async (t) => (item && item.types.includes(t) ? item.getType(t) : null);
      const png = await get('image/png'), html = await get('text/html'), text = await get('text/plain');
      const size = png ? electron.nativeImage.createFromBuffer(Buffer.from(await png.arrayBuffer())).getSize() : { width: 0, height: 0 };
      return { text: text ? await text.text() : '', html: html ? await html.text() : '', img: size, types: item ? item.types : [] };
    }),
    /** The files the next "open" dialog gives. */
    answerOpenDialog: (files) => app.evaluate(({ dialog }, filePaths) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths });
    }, files),
    /** Close the window like the user does, without waiting for a save first. */
    closeWindow: async () => {
      const exited = new Promise((res) => app.process().once('exit', res));
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
      await exited;
    },
  };
}

// launch({ tmp, env, viewport, args, userData, library, errors, recordVideo })
//   tmp       scratch folder; library = tmp/Library, user data = tmp/u
//   env       extra environment variables (STUDYNOTES_FAKE_INK, ...)
//   viewport  default { width: 1500, height: 940 }; null leaves the window size alone
//   args      extra command-line arguments for the app
//   userData / library: override the two folders above
//   errors    array that receives page errors (default: report.errors)
//   recordVideo: Playwright video options for recording the renderer
// Resolves to { app, win, ed, host } once window.__app exists.
async function launch(options = {}) {
  if (WEB) return require('./web').launch(options);
  const { tmp, env = {}, viewport = { width: 1500, height: 940 }, args = [], userData, library, errors = sharedErrors, recordVideo } = options;
  const { _electron: electron } = require('playwright-core');
  const packaged = !!process.env.STUDYNOTES_EXE;
  const libDir = library || path.join(tmp, 'Library');
  const app = await electron.launch({
    executablePath: process.env.STUDYNOTES_EXE || require('electron'),
    recordVideo,
    args: [...(packaged ? [] : [root]), '--no-sandbox', ...args],
    env: {
      ...process.env,
      STUDYNOTES_TEST: '1',
      // Windows: the app's windows stay off the screen (E2E_VISIBLE=1 shows them)
      ...(process.platform === 'win32' && !process.env.E2E_VISIBLE ? { STUDYNOTES_E2E_OFFSCREEN: '1' } : {}),
      STUDYNOTES_LIBRARY: libDir,
      STUDYNOTES_USERDATA: userData || path.join(tmp, 'u'),
      ...env,
      STUDYNOTES_E2E_RUNNER_PID: String(process.pid),
    },
  });
  try {
    const win = await app.firstWindow();
    win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    win.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    if (viewport) await win.setViewportSize(viewport);
    await win.waitForFunction(() => window.__app);
    return { app, win, ed: (fn, arg) => win.evaluate(fn, arg), host: desktopHost(app, libDir) };
  } catch (err) {
    await app.close().catch(() => {});
    throw err;
  }
}

module.exports = { launch, root, WEB, onDesktop };
