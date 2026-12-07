'use strict';
// Android emulator smoke test (runs inside CI under android-emulator-runner).
// Installs the debug APK, launches StudyNotes, drives the WebView via Chrome
// DevTools Protocol (over adb forward + Node 22 built-in WebSocket):
//   1. Verifies boot to Library with platform === 'android'
//   2. Creates a notebook and draws one pen stroke via PointerEvents
//   3. Verifies files exist in app-private storage (files/library/...)
//   4. Force-stops and relaunches the app
//   5. Verifies the notebook and stroke persisted across restart
//   6. Sends KEYCODE_BACK and verifies it closes the notebook back to Library

const { execFileSync } = require('child_process');
const assert = require('assert');

const APP_ID = 'io.github.vlmelnik.studynotes';
const ACTIVITY = `${APP_ID}/.MainActivity`;
const CDP_PORT = 9222;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(...args) {
  return execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function waitFor(label, fn, timeoutMs = 60000, intervalMs = 500) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastErr ? `: ${lastErr.message}` : ''}`);
}

async function connectWebView() {
  const pid = await waitFor('app PID', () => {
    const out = adb('shell', 'pidof', APP_ID);
    return out.split(/\s+/)[0] || '';
  }, 30000);

  const socket = await waitFor('WebView DevTools socket', () => {
    const unix = adb('shell', 'cat', '/proc/net/unix');
    const exact = `webview_devtools_remote_${pid}`;
    if (unix.includes(exact)) return exact;
    const m = /webview_devtools_remote_\d+/.exec(unix);
    return m ? m[0] : '';
  }, 30000);

  adb('forward', `tcp:${CDP_PORT}`, `localabstract:${socket}`);

  const wsUrl = await waitFor('DevTools page target', async () => {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
    const list = await res.json();
    const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    return page ? page.webSocketDebuggerUrl : '';
  }, 30000);

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', (e) => reject(new Error(e.message || 'WebSocket error')), { once: true });
  });

  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression: `(async () => { ${expression} })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS exception';
      throw new Error(desc);
    }
    return res.result ? res.result.value : undefined;
  };

  const close = () => {
    try { ws.close(); } catch { /* ignore */ }
    try { adb('forward', '--remove', `tcp:${CDP_PORT}`); } catch { /* ignore */ }
  };

  return { evalJs, close };
}

async function waitForAppReady(evalJs) {
  await waitFor('window.__app ready', () => evalJs(`
    return !!(window.__app && window.__app.info && window.__app.library && window.api);
  `), 45000);

  // Dismiss the first-run agreement dialog if present.
  await evalJs(`
    const dlg = document.querySelector('.modal-backdrop');
    if (dlg) {
      const btn = dlg.querySelector('.btn-primary');
      if (btn) btn.click();
    }
  `);
  await sleep(300);
}

async function main() {
  const apkPath = process.argv[2] || 'android/app/build/outputs/apk/debug/app-debug.apk';
  console.log('Installing APK:', apkPath);
  adb('install', '-r', apkPath);

  console.log('Launching StudyNotes...');
  adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);

  let session = await connectWebView();
  let notebookRel;
  try {
    await waitForAppReady(session.evalJs);

    const boot = await session.evalJs(`
      return {
        platform: window.__app.info.platform,
        sendCap: !!window.__app.info.capabilities.send,
        inLibrary: !window.__app.active && !!document.querySelector('.library'),
      };
    `);
    console.log('Boot state:', boot);
    assert.strictEqual(boot.platform, 'android');
    assert.strictEqual(boot.sendCap, true);
    assert.strictEqual(boot.inLibrary, true);

    notebookRel = await session.evalJs(`
      const rel = await window.api.createNotebook('', { title: 'Android Smoke' });
      await window.__app.openNotebook(rel);
      return rel;
    `);
    console.log('Created and opened notebook:', notebookRel);

    await waitFor('page canvas mounted', () => session.evalJs(`
      return !!(window.__app.active && document.querySelector('.page'));
    `), 20000);

    const strokeCount = await session.evalJs(`
      const ed = window.__app.active;
      const pageEl = document.querySelector('.page');
      const r = pageEl.getBoundingClientRect();
      const x0 = r.left + r.width * 0.25;
      const y0 = r.top + r.height * 0.25;
      const fire = (type, x, y, buttons) => pageEl.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType: 'pen',
        isPrimary: true,
        button: type === 'pointerup' ? 0 : 0,
        buttons,
        pressure: 0.6,
        clientX: x,
        clientY: y,
      }));
      fire('pointerdown', x0, y0, 1);
      for (let i = 1; i <= 6; i++) fire('pointermove', x0 + i * 18, y0 + i * 10, 1);
      fire('pointerup', x0 + 6 * 18, y0 + 6 * 10, 0);
      await ed.flush();
      const pid = ed.pages[0].id;
      return (ed.pageData(pid).strokes || []).length;
    `);
    console.log('Strokes drawn & flushed:', strokeCount);
    assert.strictEqual(strokeCount, 1);
  } finally {
    session.close();
  }

  // Verify desktop-compatible library files on Android's app-private filesystem.
  const onDisk = adb('shell', 'run-as', APP_ID, 'ls', '-la', `files/library/${notebookRel}`);
  console.log('On-device library folder:\n' + onDisk);
  assert.ok(onDisk.includes('notebook.json'), 'notebook.json must exist in files/library/<rel>');
  assert.ok(onDisk.includes('pages'), 'pages/ folder must exist in files/library/<rel>');

  console.log('Force-stopping and relaunching StudyNotes...');
  adb('shell', 'am', 'force-stop', APP_ID);
  await sleep(1000);
  adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);

  session = await connectWebView();
  try {
    await waitForAppReady(session.evalJs);

    const persisted = await session.evalJs(`
      const list = await window.api.list('');
      const found = list.notebooks.find((n) => n.path === ${JSON.stringify(notebookRel)});
      if (!found) return { found: false, strokes: 0 };
      await window.__app.openNotebook(found.path);
      const ed = window.__app.active;
      const pid = ed.pages[0].id;
      return { found: true, title: found.title, strokes: (ed.pageData(pid).strokes || []).length };
    `);
    console.log('After relaunch:', persisted);
    assert.strictEqual(persisted.found, true);
    assert.strictEqual(persisted.strokes, 1);

    // Hardware back button closes the open notebook back to the library.
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await waitFor('back button returned to library', () => session.evalJs(`
      return window.__app.active === null;
    `), 10000);
    console.log('Hardware back button closed notebook -> Library OK');
  } finally {
    session.close();
  }

  console.log('Android emulator smoke test PASSED');
}

main().catch((err) => {
  console.error('Android emulator smoke test FAILED:', err);
  process.exit(1);
});
