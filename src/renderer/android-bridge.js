// Android Capacitor integration: native share-sheet export, lifecycle flush
// (pause / visibilitychange), and hardware back button routing.
// Loaded only by src/renderer/web-entry.js (never by desktop).

import capacitorMod from '../platform/capacitor.js';
import namesMod from '../shared/names.js';

const { bytesToBase64 } = capacitorMod;
const { safeName } = namesMod;

const SHARE_CHUNK_BYTES = 768 * 1024; // 768 KiB (multiple of 3)
const PDF_EXT = '.pdf';
const MAX_PDF_STEM_CHARS = 120 - PDF_EXT.length;
const MAX_PDF_STEM_BYTES = 255 - PDF_EXT.length;

/**
 * Sanitize a PDF filename for Android's cache directory and FileProvider,
 * reusing src/shared/names.js safeName so names stay byte-safe (<= 255 UTF-8
 * bytes) and never split an emoji / surrogate pair.
 */
export function safeExportFilename(name) {
  const raw = String(name ?? '').replace(/\.pdf$/i, '').trim();
  const cleaned = safeName(raw || 'Notebook');
  let end = 0;
  let bytes = 0;
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0);
    const width = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (end + ch.length > MAX_PDF_STEM_CHARS || bytes + width > MAX_PDF_STEM_BYTES) break;
    end += ch.length;
    bytes += width;
  }
  const stem = cleaned.slice(0, end).replace(/[. ]+$/, '') || 'Notebook';
  return `${stem}${PDF_EXT}`;
}

async function clearExportCache(Filesystem, directory, cacheDir) {
  if (!cacheDir || typeof Filesystem.readdir !== 'function' || typeof Filesystem.deleteFile !== 'function') return;
  let res;
  try {
    res = await Filesystem.readdir({ path: cacheDir, directory });
  } catch {
    return; // folder does not exist yet
  }
  const files = (res && Array.isArray(res.files)) ? res.files : [];
  for (const entry of files) {
    if (entry.type !== 'file') continue;
    await Filesystem.deleteFile({ path: `${cacheDir}/${entry.name}`, directory }).catch(() => {});
  }
}

async function writeCacheBytes(Filesystem, directory, cachePath, bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (u8.length <= SHARE_CHUNK_BYTES || typeof Filesystem.appendFile !== 'function') {
    return Filesystem.writeFile({
      path: cachePath,
      data: bytesToBase64(u8),
      directory,
      recursive: true,
    });
  }
  const firstEnd = Math.min(SHARE_CHUNK_BYTES, u8.length);
  const res = await Filesystem.writeFile({
    path: cachePath,
    data: bytesToBase64(u8.subarray(0, firstEnd)),
    directory,
    recursive: true,
  });
  for (let offset = firstEnd; offset < u8.length; offset += SHARE_CHUNK_BYTES) {
    const chunk = u8.subarray(offset, Math.min(offset + SHARE_CHUNK_BYTES, u8.length));
    await Filesystem.appendFile({
      path: cachePath,
      data: bytesToBase64(chunk),
      directory,
    });
  }
  return res;
}

/**
 * Create a PDF share handler backed by @capacitor/filesystem (Directory.Cache)
 * and @capacitor/share. Cleans stale files in cacheDir before writing the new
 * PDF so repeated exports do not accumulate unbounded cache files.
 */
export function createCapacitorShareHandler({
  Filesystem,
  Share,
  Directory = { Cache: 'CACHE' },
  cacheDir = 'export',
} = {}) {
  if (!Filesystem || typeof Filesystem.writeFile !== 'function') {
    throw new TypeError('createCapacitorShareHandler requires a Capacitor Filesystem plugin');
  }
  if (!Share || typeof Share.share !== 'function') {
    throw new TypeError('createCapacitorShareHandler requires a Capacitor Share plugin');
  }

  const directory = Directory.Cache || 'CACHE';

  return async function sharePdf({ bytes, filename, title } = {}) {
    const file = safeExportFilename(filename);
    const cachePath = cacheDir ? `${cacheDir}/${file}` : file;
    await clearExportCache(Filesystem, directory, cacheDir);
    const writeRes = await writeCacheBytes(Filesystem, directory, cachePath, bytes);
    let uri = writeRes && writeRes.uri;
    if (typeof Filesystem.getUri === 'function') {
      const uriRes = await Filesystem.getUri({ path: cachePath, directory });
      if (uriRes && uriRes.uri) uri = uriRes.uri;
    }
    if (!uri) throw new Error('Could not resolve cached file URI for sharing.');
    try {
      await Share.share({
        title: title || file.replace(/\.pdf$/i, ''),
        files: [uri],
        dialogTitle: 'Share PDF',
      });
      return { method: 'share', file, uri, canceled: false };
    } catch (err) {
      if (/cancel/i.test(String((err && err.message) || err))) {
        return { method: 'share', file, uri, canceled: true };
      }
      throw err;
    }
  };
}

/**
 * Flush all open editors and any pending debounced settings write.
 * Rejects if any save fails so callers can retry or warn the user, but only
 * after the other saves have finished.
 */
export async function flushAppWork(app) {
  if (!app) return;
  const jobs = [];
  if (Array.isArray(app.editors)) {
    for (const entry of app.editors) {
      const ed = entry && entry.editor ? entry.editor : entry;
      if (ed && typeof ed.flush === 'function') jobs.push(ed.flush());
    }
  }
  if (app.saveSettings) {
    const active = typeof app.saveSettings.inFlight === 'function' ? app.saveSettings.inFlight() : null;
    if (active) jobs.push(Promise.resolve(active));
    const pending = typeof app.saveSettings.isPending === 'function' ? app.saveSettings.isPending() : false;
    if (pending && typeof app.saveSettings.flush === 'function') {
      jobs.push(Promise.resolve(app.saveSettings.flush()));
    }
  }
  const failed = (await Promise.allSettled(jobs)).find((r) => r.status === 'rejected');
  if (failed) throw failed.reason;
}

/**
 * Flush unsaved work whenever the app goes to background (@capacitor/app
 * `pause` on Android) or the document becomes hidden (`visibilitychange`).
 *
 * In a browser, closing or reloading the tab right after a change is saved on
 * `pagehide` (installWebApi's `saveOnLeave`). `beforeunload` starts that save
 * early and asks to confirm leaving only when a save has already failed.
 */
export async function installLifecycleFlush({
  App = null,
  doc = globalThis.document,
  win = globalThis.window,
  getApp = () => globalThis.window && globalThis.window.__app,
  onError = (err) => console.error('Background flush failed', err),
} = {}) {
  const runFlush = () => {
    flushAppWork(getApp()).catch(onError);
  };
  let pauseHandle = null;
  if (App && typeof App.addListener === 'function') {
    pauseHandle = await App.addListener('pause', runFlush);
  }
  const onVis = () => {
    if (doc && doc.visibilityState === 'hidden') runFlush();
  };
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', onVis);
  }
  const onBeforeUnload = (e) => {
    const states = (getApp()?.editors || []).map(({ editor }) => editor?.saveEl?.dataset.state);
    if (!states.some((s) => ['dirty', 'saving', 'error'].includes(s))) return;
    runFlush();
    if (!states.includes('error')) return;
    e.preventDefault();
    e.returnValue = '';
  };
  const guardUnload = !App && typeof win?.addEventListener === 'function';
  if (guardUnload) win.addEventListener('beforeunload', onBeforeUnload);
  return () => {
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener('visibilitychange', onVis);
    }
    if (guardUnload) win.removeEventListener('beforeunload', onBeforeUnload);
    if (pauseHandle && typeof pauseHandle.remove === 'function') {
      return pauseHandle.remove();
    }
  };
}

async function flushAndExit({ app, exitApp, confirmExit, retryDelayMs = 300 }) {
  for (let attempt = 0; ; attempt++) {
    try {
      await flushAppWork(app);
      break;
    } catch (err) {
      if (attempt < 1) {
        if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      const discard = confirmExit ? await confirmExit(err) : false;
      if (!discard) return 'exit-canceled';
      break;
    }
  }
  await exitApp();
  return 'exit';
}

/**
 * Route an Android hardware back button press:
 *   open menu -> dismissible modal -> non-dismissible modal (safe exit)
 *   -> open panel/popover -> ignore while loading/opening
 *   -> editor panels -> active text/cell edit or selection -> close notebook
 *   -> library search -> parent folder -> flush & exit app.
 * Returns a string describing the action taken.
 */
export async function handleBackButton({
  app = globalThis.window && globalThis.window.__app,
  doc = globalThis.document,
  checkMenuOpen = null,
  dismissMenu = null,
  exitApp = () => {},
  confirmExit = null,
  retryDelayMs = 300,
} = {}) {
  // The native listener is installed before the renderer starts. A Back
  // press during cold start must not be interpreted as leaving the root.
  if (!app) return 'loading';
  if (checkMenuOpen && checkMenuOpen()) {
    if (dismissMenu) dismissMenu();
    return 'menu';
  }

  if (doc) {
    const modals = doc.querySelectorAll('.modal-backdrop');
    if (modals.length) {
      const top = modals[modals.length - 1];
      if (top && top.dataset && top.dataset.noEscape) {
        // Non-dismissible modal (e.g. first-run agreement): do not trap the user.
        return flushAndExit({ app, exitApp, confirmExit, retryDelayMs });
      }
      if (typeof KeyboardEvent === 'function') {
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      }
      return 'modal';
    }

    const stickerPanel = doc.querySelector('.stk-panel');
    if (stickerPanel) {
      if (typeof KeyboardEvent === 'function') {
        doc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      }
      return 'panel';
    }

    const morePop = doc.querySelector('.bar-more-pop.open');
    if (morePop) {
      morePop.classList.remove('open');
      return 'panel';
    }
  }

  // While a notebook is opening ("Opening…"), ignore back rather than exiting.
  const isOpening = Boolean(
    (app && app.opening && app.opening.size > 0)
    || (doc && doc.querySelector('.loading-overlay'))
  );
  if (isOpening) {
    return 'loading';
  }

  if (app && app.active) {
    const ed = app.active;
    if (ed.el && ed.el.classList && ed.el.classList.contains('searching') && ed.searchPanel) {
      ed.searchPanel.close();
      return 'panel';
    }
    if (ed.aiPanel && ed.aiPanel.el) {
      ed.aiPanel.close();
      return 'panel';
    }
    if (ed.picking && typeof ed.stopPicking === 'function') {
      ed.stopPicking();
      return 'selection';
    }
    if ((ed.textEdit || ed.cellEdit) && typeof ed.finishEditing === 'function') {
      ed.finishEditing(true);
      return 'edit';
    }
    const hasObjSel = Boolean(ed.tools && ed.tools.sel);
    const hasTextSel = Boolean(ed.tools && ed.tools.textSel && (ed.tools.textSel.cur || ed.tools.textSel.span));
    if (hasObjSel || hasTextSel) {
      if (hasObjSel && typeof ed.tools.clearSelection === 'function') ed.tools.clearSelection();
      if (hasTextSel && typeof ed.tools.textSel.clear === 'function') ed.tools.textSel.clear();
      return 'selection';
    }
    await app.closeEditor(ed);
    return 'notebook';
  }

  if (app && app.library) {
    const lib = app.library;
    if (lib.searchInput && lib.searchInput.value && lib.searchInput.value.trim()) {
      lib.searchInput.value = '';
      if (typeof lib.runSearch === 'function') lib.runSearch();
      return 'search';
    }
    if (lib.folder) {
      const i = lib.folder.lastIndexOf('/');
      const parent = i >= 0 ? lib.folder.slice(0, i) : '';
      await lib.load(parent);
      return 'folder';
    }
  }

  return flushAndExit({ app, exitApp, confirmExit, retryDelayMs });
}

/**
 * Subscribe to @capacitor/app's `backButton` event and route it through
 * handleBackButton. Returns a Promise resolving to a disposer function.
 */
export async function installAndroidBackButton({
  App,
  getApp = () => globalThis.window && globalThis.window.__app,
  doc = globalThis.document,
  checkMenuOpen = null,
  dismissMenu = null,
  confirmExit = null,
} = {}) {
  if (!App || typeof App.addListener !== 'function') return () => {};
  const handle = await App.addListener('backButton', () => {
    handleBackButton({
      app: getApp(),
      doc,
      checkMenuOpen,
      dismissMenu,
      confirmExit,
      exitApp: () => App.exitApp(),
    }).catch((err) => console.error('Android back button failed', err));
  });
  return () => {
    if (handle && typeof handle.remove === 'function') return handle.remove();
  };
}
