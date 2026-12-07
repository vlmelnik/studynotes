'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCapacitorPlatform } = require('../../../src/platform/capacitor');
const { createFakeCapacitorFilesystem } = require('../platform/fake-capacitor-fs');
const { androidCapabilities, webCapabilities } = require('../../../src/shared/capabilities');

async function loadBridge() {
  return import('../../../src/renderer/android-bridge.js');
}

async function loadApiLocal() {
  return import('../../../src/renderer/api-local.js');
}

test('androidCapabilities enables send on top of webCapabilities', () => {
  const web = webCapabilities();
  const android = androidCapabilities();
  assert.equal(web.send, false);
  assert.equal(android.send, true);
  assert.equal(android.bgRemove, true);
  assert.equal(android.externalPdf, false);
  assert.equal(android.backups, false);
  assert.equal(android.chooseLibraryFolder, false);
});

test('createCapacitorShareHandler writes PDF to Directory.Cache and opens native share sheet', async () => {
  const { createCapacitorShareHandler, safeExportFilename } = await loadBridge();
  assert.equal(safeExportFilename('Lecture: 1/2?'), 'Lecture 1 2.pdf');
  assert.equal(safeExportFilename('Notes.pdf'), 'Notes.pdf');

  const fakeFs = createFakeCapacitorFilesystem();
  const calls = [];
  const fakeShare = {
    async share(opts) {
      calls.push(opts);
      return { activityType: 'com.example.mail' };
    },
  };

  const sharePdf = createCapacitorShareHandler({
    Filesystem: fakeFs,
    Share: fakeShare,
    Directory: { Cache: 'CACHE' },
  });

  const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // %PDF-1.7
  const res = await sharePdf({ bytes: pdfBytes, filename: 'Linear Algebra: Ch 1.pdf', title: 'Linear Algebra' });

  assert.equal(res.method, 'share');
  assert.equal(res.canceled, false);
  assert.equal(res.file, 'Linear Algebra Ch 1.pdf');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, 'Linear Algebra');
  assert.deepEqual(calls[0].files, ['file:///data/CACHE/export/Linear Algebra Ch 1.pdf']);

  // Verify the file actually landed in Directory.Cache with exact bytes
  const cacheBucket = fakeFs._roots.get('CACHE');
  assert.ok(cacheBucket);
  const saved = cacheBucket.files.get('export/Linear Algebra Ch 1.pdf');
  assert.ok(saved);
  assert.deepEqual([...saved.data], [...pdfBytes]);
});

test('createCapacitorShareHandler treats user cancellation without throwing', async () => {
  const { createCapacitorShareHandler } = await loadBridge();
  const fakeFs = createFakeCapacitorFilesystem();
  const fakeShare = {
    async share() { throw new Error('Share canceled'); },
  };
  const sharePdf = createCapacitorShareHandler({ Filesystem: fakeFs, Share: fakeShare });
  const res = await sharePdf({ bytes: new Uint8Array([1, 2, 3]), filename: 'Test.pdf', title: 'Test' });
  assert.equal(res.method, 'share');
  assert.equal(res.canceled, true);
});

test('handleBackButton follows menu -> modal -> panel -> close notebook -> parent folder -> exit', async () => {
  const { handleBackButton } = await loadBridge();
  const log = [];

  let menuOpen = true;
  let hasModal = true;
  let hasSticker = true;
  let hasMorePop = true;
  let searchOpen = true;
  let aiOpen = true;
  let activeNotebook = true;
  let libSearch = 'quantum';
  let libFolder = 'Physics/Mechanics';

  const makeDoc = () => ({
    querySelectorAll(sel) { return sel === '.modal-backdrop' && hasModal ? [{}] : []; },
    querySelector(sel) {
      if (sel === '.stk-panel' && hasSticker) return {};
      if (sel === '.bar-more-pop.open' && hasMorePop) {
        return { classList: { remove(c) { if (c === 'open') { hasMorePop = false; log.push('more-pop'); } } } };
      }
      return null;
    },
    dispatchEvent(ev) {
      if (ev.key === 'Escape') {
        if (hasModal) { hasModal = false; log.push('modal-esc'); }
        else if (hasSticker) { hasSticker = false; log.push('sticker-esc'); }
      }
    },
  });

  // Polyfill KeyboardEvent for pure Node test environment
  const prevKE = globalThis.KeyboardEvent;
  globalThis.KeyboardEvent = class FakeKeyboardEvent {
    constructor(type, init = {}) { this.type = type; this.key = init.key; }
  };

  try {
    const app = {
      get active() {
        if (!activeNotebook) return null;
        return {
          el: { classList: { contains: (c) => c === 'searching' && searchOpen } },
          searchPanel: { close: () => { searchOpen = false; log.push('search-panel'); } },
          aiPanel: { get el() { return aiOpen ? {} : null; }, close: () => { aiOpen = false; log.push('ai-panel'); } },
        };
      },
      async closeEditor() { activeNotebook = false; log.push('close-notebook'); },
      library: {
        searchInput: { get value() { return libSearch; }, set value(v) { libSearch = v; } },
        runSearch() { log.push('clear-lib-search'); },
        get folder() { return libFolder; },
        async load(f) { libFolder = f; log.push(`folder:${f}`); },
      },
    };

    const step = () => handleBackButton({
      app,
      doc: makeDoc(),
      checkMenuOpen: () => menuOpen,
      dismissMenu: () => { menuOpen = false; log.push('menu'); },
      exitApp: () => { log.push('exit'); },
    });

    assert.equal(await step(), 'menu');
    assert.equal(await step(), 'modal');
    assert.equal(await step(), 'panel'); // sticker
    assert.equal(await step(), 'panel'); // more popover
    assert.equal(await step(), 'panel'); // editor search panel
    assert.equal(await step(), 'panel'); // editor ai panel
    assert.equal(await step(), 'notebook'); // close open notebook
    assert.equal(await step(), 'search'); // clear library search
    assert.equal(await step(), 'folder'); // Physics/Mechanics -> Physics
    assert.equal(await step(), 'folder'); // Physics -> ''
    assert.equal(await step(), 'exit'); // root library -> exitApp

    assert.deepEqual(log, [
      'menu',
      'modal-esc',
      'sticker-esc',
      'more-pop',
      'search-panel',
      'ai-panel',
      'close-notebook',
      'clear-lib-search',
      'folder:Physics',
      'folder:',
      'exit',
    ]);
  } finally {
    if (prevKE === undefined) delete globalThis.KeyboardEvent;
    else globalThis.KeyboardEvent = prevKE;
  }
});

test('createLocalApi + Capacitor platform persists notebooks on Filesystem and shares PDFs', async () => {
  const { createCapacitorShareHandler } = await loadBridge();
  const { createLocalApi } = await loadApiLocal();
  const fakeFs = createFakeCapacitorFilesystem();
  const shared = [];
  const fakeShare = { async share(opts) { shared.push(opts); return {}; } };

  const platform = createCapacitorPlatform({ Filesystem: fakeFs, directory: 'DATA', rootDir: 'library' });
  const statePlatform = createCapacitorPlatform({ Filesystem: fakeFs, directory: 'DATA', rootDir: 'state' });
  const sharePdf = createCapacitorShareHandler({ Filesystem: fakeFs, Share: fakeShare });

  const { api, dispose } = await createLocalApi({
    platform,
    stateFs: statePlatform.fs,
    platformName: 'android',
    libraryLabel: 'On-device storage',
    capabilities: androidCapabilities(),
    sharePdf,
  });

  try {
    const info = await api.info();
    assert.equal(info.platform, 'android');
    assert.equal(info.libraryRoot, 'On-device storage');
    assert.equal(info.capabilities.send, true);

    const rel = await api.createNotebook('', { title: 'Physics' });
    await api.writePage(rel, 'p1', { strokes: [{ id: 's1', tool: 'pen', color: '#000', width: 2, pts: [[10, 10], [50, 50]] }] });

    // Verify desktop-compatible folder structure under DATA/library/
    const dataBucket = fakeFs._roots.get('DATA');
    assert.ok(dataBucket.files.has(`library/${rel}/notebook.json`));
    assert.ok(dataBucket.files.has(`library/${rel}/pages/p1.json`));

    // Export and Send both write to Cache and invoke Share.share
    const exportedName = await api.exportPdf(rel, null);
    assert.equal(exportedName, 'Physics.pdf');
    assert.equal(shared.length, 1);
    assert.match(shared[0].files[0], /^file:\/\/\/data\/CACHE\/export\/Physics\.pdf$/);

    const sendRes = await api.send(rel, null, 'share', 'page 1');
    assert.equal(sendRes.method, 'share');
    assert.equal(shared.length, 2);
    assert.match(shared[1].files[0], /^file:\/\/\/data\/CACHE\/export\/Physics/);
  } finally {
    dispose();
  }
});
