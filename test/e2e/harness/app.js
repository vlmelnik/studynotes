// Starts the real app with Playwright. STUDYNOTES_EXE runs a packaged build
// instead of the dev sources.
const { _electron: electron } = require('playwright-core');
const path = require('path');
const { errors: sharedErrors } = require('./report');

const root = path.join(__dirname, '..', '..', '..');

// launch({ tmp, env, viewport, args, userData, library, errors })
//   tmp       scratch folder; library = tmp/Library, user data = tmp/u
//   env       extra environment variables (STUDYNOTES_FAKE_INK, ...)
//   viewport  default { width: 1500, height: 940 }; null leaves the window size alone
//   args      extra command-line arguments for the app
//   userData / library: override the two folders above
//   errors    array that receives page errors (default: report.errors)
// Resolves to { app, win, ed } once window.__app exists.
async function launch({ tmp, env = {}, viewport = { width: 1500, height: 940 }, args = [], userData, library, errors = sharedErrors } = {}) {
  const packaged = !!process.env.STUDYNOTES_EXE;
  const app = await electron.launch({
    executablePath: process.env.STUDYNOTES_EXE || require('electron'),
    args: [...(packaged ? [] : [root]), '--no-sandbox', ...args],
    env: {
      ...process.env,
      STUDYNOTES_TEST: '1',
      // Windows: the app's windows stay off the screen (E2E_VISIBLE=1 shows them)
      ...(process.platform === 'win32' && !process.env.E2E_VISIBLE ? { STUDYNOTES_E2E_OFFSCREEN: '1' } : {}),
      STUDYNOTES_LIBRARY: library || path.join(tmp, 'Library'),
      STUDYNOTES_USERDATA: userData || path.join(tmp, 'u'),
      ...env,
    },
  });
  const win = await app.firstWindow();
  // off the screen the window never gets the focus: the page acts as if it had it (clipboard, focus events)
  if (process.platform === 'win32' && !process.env.E2E_VISIBLE) {
    const focus = async (p) => { try { await (await p.context().newCDPSession(p)).send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch { /* closed */ } };
    await focus(win);
    app.on('window', focus);
  }
  win.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  win.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  if (viewport) await win.setViewportSize(viewport);
  await win.waitForFunction(() => window.__app);
  return { app, win, ed: (fn, arg) => win.evaluate(fn, arg) };
}

module.exports = { launch, root };
