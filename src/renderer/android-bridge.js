// Android Capacitor integration: native share-sheet export and hardware back
// button routing. Loaded only by src/renderer/web-entry.js (never by desktop).

import capacitorMod from '../platform/capacitor.js';

const { bytesToBase64 } = capacitorMod;

/** Sanitize a PDF filename for Android's cache directory and FileProvider. */
export function safeExportFilename(name) {
  const base = String(name || 'Notebook.pdf')
    .replace(/\.pdf$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'Notebook';
  return `${base}.pdf`;
}

/**
 * Create a PDF share handler backed by @capacitor/filesystem (Directory.Cache)
 * and @capacitor/share.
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
    const writeRes = await Filesystem.writeFile({
      path: cachePath,
      data: bytesToBase64(bytes),
      directory,
      recursive: true,
    });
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
 * Route an Android hardware back button press:
 *   open menu -> open modal -> open panel/popover -> close notebook -> parent folder -> exit app.
 * Returns a string describing the action taken.
 */
export async function handleBackButton({
  app = globalThis.window && globalThis.window.__app,
  doc = globalThis.document,
  checkMenuOpen = null,
  dismissMenu = null,
  exitApp = () => {},
} = {}) {
  if (checkMenuOpen && checkMenuOpen()) {
    if (dismissMenu) dismissMenu();
    return 'menu';
  }

  if (doc) {
    const modals = doc.querySelectorAll('.modal-backdrop');
    if (modals.length) {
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

  await exitApp();
  return 'exit';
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
} = {}) {
  if (!App || typeof App.addListener !== 'function') return () => {};
  const handle = await App.addListener('backButton', () => {
    handleBackButton({
      app: getApp(),
      doc,
      checkMenuOpen,
      dismissMenu,
      exitApp: () => App.exitApp(),
    }).catch((err) => console.error('Android back button failed', err));
  });
  return () => {
    if (handle && typeof handle.remove === 'function') return handle.remove();
  };
}
