'use strict';
// Android emulator smoke test (runs inside CI under android-emulator-runner).
// Installs the debug APK, launches StudyNotes, drives the WebView via Chrome
// DevTools Protocol (over adb forward + Node 22 built-in WebSocket):
//   1. Verifies boot to Library with platform === 'android', WebView >= 119, and SnFiles available
//   2. Creates a notebook, draws one pen stroke via PointerEvents, flushes, and verifies files on disk
//   3. Imports a generated > 768 KiB synthetic PDF, opens it, asserts page 1 renders non-blank pixels
//   4. Force-stops and relaunches; reopens the imported PDF, asserts page 1 renders and
//      convertFileSrc + fetch read path was used with zero fallbacks
//   5. Opens the stroke notebook, draws a 2nd stroke WITHOUT calling ed.flush(), sends KEYCODE_HOME
//      (tests pause/visibilitychange background flush), force-stops, relaunches, and asserts both
//      strokes persisted
//   6. Sends KEYCODE_BACK and verifies it closes the notebook back to Library

const { execFileSync } = require('child_process');
const assert = require('assert');

const APP_ID = 'io.github.vlmelnik.studynotes';
const ACTIVITY = `${APP_ID}/.MainActivity`;
const CDP_PORT = 9222;
const LARGE_PDF_MIN_BYTES = 768 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function adb(...args) {
  return execFileSync('adb', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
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

function formatRemoteArg(arg) {
  if (!arg) return '';
  if (arg.description) return arg.description;
  if (arg.value !== undefined) return String(arg.value);
  return arg.type || '';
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
  const consoleErrors = [];

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled') {
      const p = msg.params || {};
      if (p.type === 'error' || p.type === 'warning') {
        const text = (p.args || []).map(formatRemoteArg).join(' ');
        consoleErrors.push(`[console.${p.type}] ${text}`);
      }
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params && msg.params.exceptionDetails;
      const desc = (d && (d.exception?.description || d.text)) || 'uncaught exception';
      consoleErrors.push(`[exception] ${desc}`);
    } else if (msg.method === 'Log.entryAdded') {
      const e = msg.params && msg.params.entry;
      if (e && (e.level === 'error' || e.level === 'warning')) {
        consoleErrors.push(`[log.${e.level}] ${e.text || ''}${e.url ? ` (${e.url})` : ''}`);
      }
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Runtime.enable').catch(() => {});
  await send('Log.enable').catch(() => {});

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

  const dumpDiagnostics = async () => {
    try {
      const pageText = await evalJs(`
        return {
          url: String(location.href || ''),
          readyState: document.readyState,
          focused: document.hasFocus(),
          visibility: document.visibilityState,
          opening: window.__app?.opening?.size,
          overlays: document.querySelectorAll('.loading-overlay, .modal-backdrop').length,
          bodyText: (document.body && (document.body.innerText || document.body.textContent) || '').slice(0, 2000),
          userAgent: navigator.userAgent,
          platformStats: typeof window.__snPlatformStats === 'function' ? window.__snPlatformStats() : null,
        };
      `);
      console.error('--- WebView page diagnostics ---');
      console.error('URL:', pageText.url);
      console.error('User-Agent:', pageText.userAgent);
      console.error('ReadyState, focus, visibility, opening, overlays:', pageText.readyState, pageText.focused, pageText.visibility, pageText.opening, pageText.overlays);
      console.error('Platform stats:', JSON.stringify(pageText.platformStats));
      console.error('Page text:', JSON.stringify(pageText.bodyText));
    } catch (diagErr) {
      console.error('Could not read WebView page text:', diagErr.message);
    }
    console.error('--- WebView console errors/warnings ---');
    if (consoleErrors.length) {
      for (const line of consoleErrors.slice(-40)) console.error(' ', line);
    } else {
      console.error('  (none captured)');
    }
  };

  const close = () => {
    try { ws.close(); } catch { /* ignore */ }
    try { adb('forward', '--remove', `tcp:${CDP_PORT}`); } catch { /* ignore */ }
  };

  return { evalJs, dumpDiagnostics, consoleErrors, close };
}

function dumpLogcat() {
  try {
    const raw = adb('logcat', '-d', '-t', '400');
    const filtered = raw
      .split(/\r?\n/)
      .filter((line) => /Capacitor|chromium|AndroidRuntime|WebView|SnFiles|studynotes/i.test(line));
    console.error('--- adb logcat tail (Capacitor/chromium/AndroidRuntime) ---');
    const lines = filtered.length ? filtered.slice(-80) : raw.split(/\r?\n/).slice(-40);
    for (const line of lines) console.error(line);
  } catch (err) {
    console.error('Could not read adb logcat:', err.message);
  }
}

async function waitForAppReady(evalJs) {
  await waitFor('window.__app ready', () => evalJs(`
    return !!(window.__app && window.__app.info && window.__app.library && window.api);
  `), 45000);

  // Dismiss the first-run agreement dialog if present and wait for it to save & close.
  const hadModal = await evalJs(`
    const dlg = document.querySelector('.modal-backdrop');
    if (dlg) {
      const btn = dlg.querySelector('.btn-primary');
      if (btn) { btn.click(); return true; }
    }
    return false;
  `);
  if (hadModal) {
    await waitFor('agreement modal closed', () => evalJs(`
      return !document.querySelector('.modal-backdrop');
    `), 15000);
  }
}

async function waitForPdfRendered(evalJs) {
  return waitFor('PDF page 1 canvas rendered with non-blank pixels', () => evalJs(`
    const canvas = document.querySelector('.page canvas.bg-canvas');
    if (!canvas || !canvas.width || !canvas.height) return null;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
    const total = width * height;
    const step = Math.max(1, Math.floor(total / 4000));
    let sampled = 0;
    let nonWhite = 0;
    for (let i = 0; i < total; i += step) {
      sampled++;
      const o = i * 4;
      if (data[o + 3] > 200 && (data[o] < 240 || data[o + 1] < 240 || data[o + 2] < 240)) {
        nonWhite++;
      }
    }
    if (nonWhite < 50) return null;
    return { width, height, sampled, nonWhite };
  `), 30000, 500);
}

// Synthetic > 768 KiB single-page PDF containing a 600x460 uncompressed RGB
// checkerboard image (~829 KiB), generated in-memory with zero external files.
const GENERATE_LARGE_PDF_FN_SRC = `
  function generateLargePdfBytes() {
    const w = 600, h = 460;
    const pixels = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 3;
        const block = (((x >> 5) + (y >> 5)) & 1);
        pixels[o] = block ? 30 : 215;
        pixels[o + 1] = block ? 110 : 75;
        pixels[o + 2] = block ? 210 : 40;
      }
    }
    const enc = new TextEncoder();
    const parts = [];
    let len = 0;
    const pushStr = (s) => { const b = enc.encode(s); parts.push(b); len += b.length; };
    const pushBytes = (b) => { parts.push(b); len += b.length; };
    const offsets = [0];
    pushStr('%PDF-1.4\\n');
    pushBytes(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));
    const obj = (n, bodyStr, streamBytes) => {
      offsets[n] = len;
      pushStr(n + ' 0 obj\\n' + bodyStr);
      if (streamBytes) {
        pushStr('\\nstream\\n');
        pushBytes(streamBytes);
        pushStr('\\nendstream\\nendobj\\n');
      } else {
        pushStr('\\nendobj\\n');
      }
    };
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>');
    obj(4, '<< /Type /XObject /Subtype /Image /Width ' + w + ' /Height ' + h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ' + pixels.length + ' >>', pixels);
    const content = enc.encode('q 512 0 0 600 50 96 cm /Im1 Do Q\\n');
    obj(5, '<< /Length ' + content.length + ' >>', content);
    const xrefPos = len;
    pushStr('xref\\n0 ' + offsets.length + '\\n0000000000 65535 f \\n');
    for (let i = 1; i < offsets.length; i++) {
      pushStr(String(offsets[i]).padStart(10, '0') + ' 00000 n \\n');
    }
    pushStr('trailer\\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\\nstartxref\\n' + xrefPos + '\\n%%EOF\\n');
    const out = new Uint8Array(len);
    let pos = 0;
    for (const p of parts) { out.set(p, pos); pos += p.length; }
    return out;
  }
`;

async function main() {
  const apkPath = process.argv[2] || 'android/app/build/outputs/apk/debug/app-debug.apk';
  console.log('Installing APK:', apkPath);
  adb('install', '-r', apkPath);

  console.log('Launching StudyNotes...');
  adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);

  let session = await connectWebView();
  let notebookRel;
  let notebookPageId;
  let pdfRel;
  try {
    await waitForAppReady(session.evalJs);

    const boot = await session.evalJs(`
      const m = /Chrome\\/(\\d+)/.exec(navigator.userAgent || '');
      return {
        platform: window.__app.info.platform,
        sendCap: !!window.__app.info.capabilities.send,
        snFiles: !!(window.Capacitor && window.Capacitor.isPluginAvailable && window.Capacitor.isPluginAvailable('SnFiles')),
        inLibrary: !window.__app.active && !!document.querySelector('.library'),
        chromeMajor: m ? Number(m[1]) : 0,
        userAgent: navigator.userAgent,
      };
    `);
    console.log('Boot state:', boot);
    assert.strictEqual(boot.platform, 'android');
    assert.strictEqual(boot.sendCap, true);
    assert.strictEqual(boot.snFiles, true, 'native SnFiles plugin must be registered');
    assert.strictEqual(boot.inLibrary, true);
    assert.ok(boot.chromeMajor >= 119, `WebView Chrome major must be >= 119, got ${boot.chromeMajor} (${boot.userAgent})`);

    // --- 1. Create a notebook, draw one stroke, flush ---
    notebookRel = await session.evalJs(`
      const rel = await window.api.createNotebook('', { title: 'Android Smoke' });
      await window.__app.openNotebook(rel);
      return rel;
    `);
    console.log('Created and opened notebook:', notebookRel);

    await waitFor('page canvas mounted', () => session.evalJs(`
      return !!(window.__app.active && document.querySelector('.page'));
    `), 20000);

    const strokeRes = await session.evalJs(`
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
        button: 0,
        buttons,
        pressure: 0.6,
        clientX: x,
        clientY: y,
      }));
      fire('pointerdown', x0, y0, 1);
      for (let i = 1; i <= 6; i++) fire('pointermove', x0 + i * 18, y0 + i * 10, 1);
      fire('pointerup', x0 + 6 * 18, y0 + 6 * 10, 0);
      const pid = ed.pages[0].id;
      const count = () => ed.pageData(pid).strokes.length;
      ed.undo();
      const undone = count();
      ed.redo();
      const redone = count();
      ed.insertPage(0, 'blank');
      const added = ed.pages.length;
      await ed.deletePage(1);
      const remaining = ed.pages.map(p => p.id);
      const data = ed.pageData(pid);
      ed.setPageData(pid, { ...data, texts: [...data.texts, {
        id: 'restart', x: 60, y: 80, w: 200, fs: 14, ff: 'sans', c: '#222222', text: 'Android restart',
      }] });
      await ed.flush();
      await window.__app.closeEditor(ed);
      return { pid, undone, redone, added, remaining, strokes: (ed.pageData(pid).strokes || []).length };
    `);
    notebookPageId = strokeRes.pid;
    console.log('Strokes drawn & flushed:', strokeRes);
    assert.strictEqual(strokeRes.strokes, 1);
    assert.deepStrictEqual([strokeRes.undone, strokeRes.redone], [0, 1]);
    assert.strictEqual(strokeRes.added, 2);
    assert.deepStrictEqual(strokeRes.remaining, [notebookPageId]);

    // --- 2. Import generated > 768 KiB synthetic PDF, open & assert page 1 renders ---
    const imported = await session.evalJs(`
      ${GENERATE_LARGE_PDF_FN_SRC}
      const pdfBytes = generateLargePdfBytes();
      const origClick = HTMLInputElement.prototype.click;
      HTMLInputElement.prototype.click = function () {
        if (this.type === 'file') {
          const dt = new DataTransfer();
          dt.items.add(new File([pdfBytes], 'SmokeLarge.pdf', { type: 'application/pdf' }));
          this.files = dt.files;
          this.dispatchEvent(new Event('change'));
          return;
        }
        return origClick.apply(this, arguments);
      };
      let rels;
      try {
        rels = await window.api.importDialog('');
      } finally {
        HTMLInputElement.prototype.click = origClick;
      }
      if (!rels || !rels.length) throw new Error('importDialog returned no notebooks');
      await window.__app.openNotebook(rels[0]);
      const ed = window.__app.active;
      return { rel: rels[0], bytes: pdfBytes.length, pageCount: ed.pages.length };
    `);
    pdfRel = imported.rel;
    console.log('Imported & opened large PDF:', imported);
    assert.ok(imported.bytes > LARGE_PDF_MIN_BYTES, `generated PDF must exceed 768 KiB, got ${imported.bytes}`);
    assert.strictEqual(imported.pageCount, 1);

    const rendered1 = await waitForPdfRendered(session.evalJs);
    console.log('PDF page 1 rendered (initial):', rendered1);
    assert.ok(rendered1.nonWhite >= 50, 'PDF page 1 must render non-blank pixels');
  } catch (err) {
    await session.dumpDiagnostics();
    throw err;
  } finally {
    session.close();
  }

  // Verify desktop-compatible library files on Android's app-private filesystem.
  // A save may still be in flight right after opening (its temp file exists for a moment):
  // a temp file only counts as leftover when it is still there once the app has gone quiet.
  const listQuiet = async (rel, label) => {
    let out = '';
    try {
      await waitFor(`no .sn-*.tmp left in ${label}`, () => {
        out = adb('shell', 'run-as', APP_ID, 'ls', '-la', shellQuote(`files/library/${rel}`));
        return !/\.sn-[0-9a-f]+\.tmp/.test(out);
      }, 10000, 500);
    } catch (err) {
      console.log(`${label} folder:\n` + out);
      throw err;
    }
    return out;
  };
  const onDiskNb = await listQuiet(notebookRel, 'stroke notebook');
  console.log('On-device stroke notebook folder:\n' + onDiskNb);
  assert.ok(onDiskNb.includes('notebook.json'), 'notebook.json must exist in files/library/<rel>');
  assert.ok(onDiskNb.includes('pages'), 'pages/ folder must exist in files/library/<rel>');

  const onDiskPdf = await listQuiet(pdfRel, 'PDF notebook');
  console.log('On-device PDF notebook folder:\n' + onDiskPdf);
  assert.ok(onDiskPdf.includes('source.pdf'), 'source.pdf must exist on device');
  const pdfDiskSize = Number(adb('shell', 'run-as', APP_ID, 'stat', '-c', '%s', shellQuote(`files/library/${pdfRel}/source.pdf`)).trim());
  console.log('On-device source.pdf bytes:', pdfDiskSize);
  assert.ok(pdfDiskSize > LARGE_PDF_MIN_BYTES, `source.pdf on disk must exceed 768 KiB, got ${pdfDiskSize}`);

  // --- 3. Force-stop #1 and relaunch: verify PDF persists, renders, and uses convertFileSrc + fetch ---
  console.log('Force-stopping #1 and relaunching StudyNotes...');
  adb('shell', 'am', 'force-stop', APP_ID);
  await sleep(1000);
  adb('shell', 'am', 'start', '-W', '-n', ACTIVITY);

  session = await connectWebView();
  try {
    await waitForAppReady(session.evalJs);

    const reopenedPdf = await session.evalJs(`
      const list = await window.api.list('');
      const found = list.notebooks.find((n) => n.path === ${JSON.stringify(pdfRel)});
      if (!found) return { found: false };
      await window.__app.openNotebook(found.path);
      return { found: true, pages: window.__app.active.pages.length };
    `);
    console.log('Reopened PDF after force-stop:', reopenedPdf);
    assert.strictEqual(reopenedPdf.found, true);
    assert.strictEqual(reopenedPdf.pages, 1);

    const rendered2 = await waitForPdfRendered(session.evalJs);
    console.log('PDF page 1 rendered (after relaunch):', rendered2);
    assert.ok(rendered2.nonWhite >= 50, 'PDF page 1 must render non-blank pixels after relaunch');

    const stats = await session.evalJs(`
      return typeof window.__snPlatformStats === 'function' ? window.__snPlatformStats() : null;
    `);
    console.log('Storage read stats after relaunch + PDF open:', stats);
    assert.ok(stats && stats.library, '__snPlatformStats must expose library stats');
    assert.ok(stats.library.fetchReads > 0, `expected convertFileSrc + fetch reads > 0, got ${stats.library.fetchReads}`);
    assert.strictEqual(stats.library.fetchReadFallbacks, 0, `expected zero fetch fallbacks, got ${stats.library.fetchReadFallbacks}`);
    assert.strictEqual(stats.library.bridgeReads, 0, `expected zero base64 bridge reads, got ${stats.library.bridgeReads}`);

    // --- 4. Open stroke notebook, draw 2nd stroke WITHOUT ed.flush(), then send KEYCODE_HOME ---
    await session.evalJs(`
      await window.__app.closeEditor(window.__app.active);
      await window.__app.openNotebook(${JSON.stringify(notebookRel)});
    `);
    await waitFor('stroke notebook page mounted', () => session.evalJs(`
      const p = document.querySelector('.page');
      return !!(window.__app.active && p && p.getBoundingClientRect().width > 0);
    `), 20000);

    const beforeHome = await session.evalJs(`
      const ed = window.__app.active;
      const pid = ed.pages[0].id;
      const before = (ed.pageData(pid).strokes || []).length;
      if (before !== 1) return { before, after: before, pending: false };
      const pageEl = document.querySelector('.page');
      const r = pageEl.getBoundingClientRect();
      const x0 = r.left + r.width * 0.25;
      const y0 = r.top + r.height * 0.45;
      const fire = (type, x, y, buttons) => pageEl.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 2,
        pointerType: 'pen',
        isPrimary: true,
        button: 0,
        buttons,
        pressure: 0.6,
        clientX: x,
        clientY: y,
      }));
      fire('pointerdown', x0, y0, 1);
      for (let i = 1; i <= 6; i++) fire('pointermove', x0 + i * 18, y0 + i * 8, 1);
      fire('pointerup', x0 + 6 * 18, y0 + 6 * 8, 0);
      // Do NOT call ed.flush(), and stop the normal autosave timer: only the
      // pause/visibilitychange flush after KEYCODE_HOME may write this stroke.
      if (ed.saveSoon && ed.saveSoon.cancel) ed.saveSoon.cancel();
      return {
        before,
        after: (ed.pageData(pid).strokes || []).length,
        dirtyCount: ed.dirtyPages.size,
      };
    `);
    // Send KEYCODE_HOME right away so pause/visibilitychange flushes the pending stroke.
    adb('shell', 'input', 'keyevent', 'KEYCODE_HOME');
    console.log('Stroke 2 drawn (unflushed) & KEYCODE_HOME sent:', beforeHome);
    assert.strictEqual(beforeHome.before, 1);
    assert.strictEqual(beforeHome.after, 2);
    assert.ok(beforeHome.dirtyCount >= 1, 'stroke 2 should still be unsaved when KEYCODE_HOME is sent');
  } catch (err) {
    await session.dumpDiagnostics();
    throw err;
  } finally {
    session.close();
  }

  // Wait for the background pause/visibilitychange flush to write stroke 2 to disk.
  const pageFilePath = `files/library/${notebookRel}/pages/${notebookPageId}.json`;
  await waitFor('background flush persisted stroke 2 to disk', () => {
    const raw = adb('shell', 'run-as', APP_ID, 'cat', shellQuote(pageFilePath));
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed.strokes) && parsed.strokes.length === 2;
  }, 15000, 300);
  console.log('Confirmed stroke 2 persisted to disk after KEYCODE_HOME');

  // --- 5. Force-stop #2 and relaunch: assert stroke 2 survived + KEYCODE_BACK works ---
  console.log('Force-stopping #2 and relaunching StudyNotes...');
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
      return { found: true, title: found.title, text: ed.pageData(pid).texts[0]?.text,
        pages: ed.pages.map(p => p.id), strokes: (ed.pageData(pid).strokes || []).length };
    `);
    console.log('After force-stop #2:', persisted);
    assert.strictEqual(persisted.found, true);
    assert.strictEqual(persisted.strokes, 2, 'both strokes (including KEYCODE_HOME unflushed stroke) must survive force-stop');

    assert.strictEqual(persisted.text, 'Android restart');
    assert.deepStrictEqual(persisted.pages, [notebookPageId]);

    // CDP can evaluate scripts before the relaunched Activity has input
    // focus. Send exactly one hardware event to a foreground, idle editor.
    await waitFor('foreground editor ready for Back', () => session.evalJs(`
      return document.visibilityState === 'visible' && document.hasFocus()
        && window.__app.active && !window.__app.opening.size
        && !document.querySelector('.loading-overlay, .modal-backdrop');
    `), 20000, 100);
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK');
    await waitFor('back button returned to library', () => session.evalJs(`
      return window.__app.active === null;
    `), 10000);
    console.log('Hardware back button closed notebook -> Library OK');
    const restored = await session.evalJs(`
      const rel = ${JSON.stringify(notebookRel)};
      await window.api.trash(rel);
      const hidden = !(await window.api.list('')).notebooks.some(n => n.path === rel);
      const items = await window.api.listTrash();
      if (items.length !== 1) return { hidden, count: items.length };
      await window.api.restoreTrash(items[0].id);
      await window.__app.openNotebook(rel);
      const ed = window.__app.active;
      const data = ed.pageData(ed.pages[0].id);
      return { hidden, strokes: data.strokes.length, text: data.texts[0]?.text };
    `);
    assert.deepStrictEqual(restored, { hidden: true, strokes: 2, text: 'Android restart' });
  } catch (err) {
    await session.dumpDiagnostics();
    throw err;
  } finally {
    session.close();
  }

  console.log('Android emulator smoke test PASSED');
}

main().catch((err) => {
  console.error('Android emulator smoke test FAILED:', err);
  dumpLogcat();
  process.exit(1);
});
