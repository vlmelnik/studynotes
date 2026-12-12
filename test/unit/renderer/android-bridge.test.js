'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCapacitorPlatform } = require('../../../src/platform/capacitor');
const { createFakeCapacitorFilesystem, createFakeSnFiles } = require('../platform/fake-capacitor-fs');
const { androidCapabilities, webCapabilities } = require('../../../src/shared/capabilities');

async function loadBridge() {
  return import('../../../src/renderer/android-bridge.js');
}

async function loadApiLocal() {
  return import('../../../src/renderer/api-local.js');
}

test('Back during cold start cannot exit before the renderer is ready', async () => {
  const { handleBackButton } = await loadBridge();
  let exited = false;
  const action = await handleBackButton({ app: null, doc: null, exitApp: () => { exited = true; } });
  assert.equal(action, 'loading');
  assert.equal(exited, false);
});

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

test('safeExportFilename reuses safeName: byte-safe, no split emoji, handles device names', async () => {
  const { safeExportFilename } = await loadBridge();
  assert.equal(safeExportFilename('Lecture: 1/2?'), 'Lecture 1 2.pdf');
  assert.equal(safeExportFilename('Notes.pdf'), 'Notes.pdf');
  assert.equal(safeExportFilename('CON'), '_CON.pdf');
  assert.equal(safeExportFilename(''), 'Notebook.pdf');

  // 70 four-byte emojis = 280 UTF-8 bytes: must truncate cleanly <= 255 bytes
  // without splitting any UTF-16 surrogate pair.
  const longEmoji = '📘'.repeat(70);
  const safe = safeExportFilename(longEmoji);
  assert.ok(safe.endsWith('.pdf'));
  assert.ok(Buffer.byteLength(safe, 'utf8') <= 255, `byte length ${Buffer.byteLength(safe, 'utf8')} <= 255`);
  assert.ok(safe.length <= 120, `char length ${safe.length} <= 120`);
  // No unpaired surrogate code units
  assert.equal(/[\uD800-\uDFFF]/.test(safe.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')), false);
});

test('createCapacitorShareHandler clears old cache/export files before writing and shares PDF', async () => {
  const { createCapacitorShareHandler } = await loadBridge();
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

  const pdfBytes1 = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
  const res1 = await sharePdf({ bytes: pdfBytes1, filename: 'Linear Algebra: Ch 1.pdf', title: 'Linear Algebra' });
  assert.equal(res1.method, 'share');
  assert.equal(res1.canceled, false);
  assert.equal(res1.file, 'Linear Algebra Ch 1.pdf');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].title, 'Linear Algebra');
  assert.deepEqual(calls[0].files, ['file:///data/CACHE/export/Linear Algebra Ch 1.pdf']);

  // Second export must delete the stale first PDF from cache/export before writing.
  const pdfBytes2 = new Uint8Array([37, 80, 68, 70, 45, 50]);
  const res2 = await sharePdf({ bytes: pdfBytes2, filename: 'Calculus.pdf', title: 'Calculus' });
  assert.equal(res2.file, 'Calculus.pdf');
  const cacheBucket = fakeFs._roots.get('CACHE');
  assert.deepEqual([...cacheBucket.files.keys()], ['export/Calculus.pdf']);
  assert.deepEqual([...cacheBucket.files.get('export/Calculus.pdf').data], [...pdfBytes2]);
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

test('installLifecycleFlush flushes open editors and pending settings on pause and visibilitychange(hidden)', async () => {
  const { installLifecycleFlush } = await loadBridge();
  const log = [];
  let settingsPending = true;

  const app = {
    editors: [
      { editor: { async flush() { log.push('ed1'); } } },
      { editor: { async flush() { log.push('ed2'); } } },
    ],
    saveSettings: {
      isPending: () => settingsPending,
      async flush() { settingsPending = false; log.push('settings'); },
    },
  };

  const capListeners = new Map();
  const fakeCapApp = {
    async addListener(ev, fn) {
      capListeners.set(ev, fn);
      return { remove() { capListeners.delete(ev); } };
    },
  };
  const docListeners = new Map();
  let visState = 'visible';
  const fakeDoc = {
    get visibilityState() { return visState; },
    addEventListener(ev, fn) { docListeners.set(ev, fn); },
    removeEventListener(ev) { docListeners.delete(ev); },
  };

  const dispose = await installLifecycleFlush({ App: fakeCapApp, doc: fakeDoc, getApp: () => app });
  try {
    // pause flushes editors + pending settings
    capListeners.get('pause')();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(log, ['ed1', 'ed2', 'settings']);

    // visibilitychange while visible does nothing
    log.length = 0;
    visState = 'visible';
    docListeners.get('visibilitychange')();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(log, []);

    // visibilitychange to hidden flushes editors (and skips non-pending settings)
    visState = 'hidden';
    docListeners.get('visibilitychange')();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(log, ['ed1', 'ed2']);
  } finally {
    await dispose();
  }
  assert.equal(capListeners.size, 0);
  assert.equal(docListeners.size, 0);
});

test('handleBackButton follows menu -> modal -> panel -> edit -> selection -> notebook -> search -> folder -> flush & exit', async () => {
  const { handleBackButton } = await loadBridge();
  const log = [];

  let menuOpen = true;
  let hasModal = true;
  let hasSticker = true;
  let hasMorePop = true;
  let searchOpen = true;
  let aiOpen = true;
  let hasTextEdit = true;
  let hasSel = true;
  let activeNotebook = true;
  let libSearch = 'quantum';
  let libFolder = 'Physics/Mechanics';
  let settingsPending = true;

  const makeDoc = () => ({
    querySelectorAll(sel) { return sel === '.modal-backdrop' && hasModal ? [{ dataset: {} }] : []; },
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

  const prevKE = globalThis.KeyboardEvent;
  globalThis.KeyboardEvent = class FakeKeyboardEvent {
    constructor(type, init = {}) { this.type = type; this.key = init.key; }
  };

  try {
    const app = {
      opening: new Set(),
      editors: [{ editor: { async flush() { log.push('flush-ed'); } } }],
      saveSettings: {
        isPending: () => settingsPending,
        async flush() { settingsPending = false; log.push('flush-settings'); },
      },
      get active() {
        if (!activeNotebook) return null;
        return {
          el: { classList: { contains: (c) => c === 'searching' && searchOpen } },
          searchPanel: { close: () => { searchOpen = false; log.push('search-panel'); } },
          aiPanel: { get el() { return aiOpen ? {} : null; }, close: () => { aiOpen = false; log.push('ai-panel'); } },
          get textEdit() { return hasTextEdit ? { id: 't1' } : null; },
          finishEditing() { hasTextEdit = false; log.push('finish-edit'); },
          tools: {
            get sel() { return hasSel ? { pageId: 'p1' } : null; },
            clearSelection() { hasSel = false; log.push('clear-sel'); },
          },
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
      retryDelayMs: 0,
    });

    assert.equal(await step(), 'menu');
    assert.equal(await step(), 'modal');
    assert.equal(await step(), 'panel'); // sticker
    assert.equal(await step(), 'panel'); // more popover
    assert.equal(await step(), 'panel'); // editor search panel
    assert.equal(await step(), 'panel'); // editor ai panel
    assert.equal(await step(), 'edit'); // finish text edit before closing notebook
    assert.equal(await step(), 'selection'); // clear selection before closing notebook
    assert.equal(await step(), 'notebook'); // close open notebook
    assert.equal(await step(), 'search'); // clear library search
    assert.equal(await step(), 'folder'); // Physics/Mechanics -> Physics
    assert.equal(await step(), 'folder'); // Physics -> ''
    assert.equal(await step(), 'exit'); // root library -> flush -> exitApp

    assert.deepEqual(log, [
      'menu',
      'modal-esc',
      'sticker-esc',
      'more-pop',
      'search-panel',
      'ai-panel',
      'finish-edit',
      'clear-sel',
      'close-notebook',
      'clear-lib-search',
      'folder:Physics',
      'folder:',
      'flush-ed',
      'flush-settings',
      'exit',
    ]);
  } finally {
    if (prevKE === undefined) delete globalThis.KeyboardEvent;
    else globalThis.KeyboardEvent = prevKE;
  }
});

test('handleBackButton: agreement modal does not trap user, loading blocks exit, failed flush asks before exiting', async () => {
  const { handleBackButton } = await loadBridge();

  // 1. Non-dismissible first-run agreement dialog (data-no-escape="1") exits cleanly instead of trapping.
  let exited = 0;
  const agreeDoc = {
    querySelectorAll: (sel) => (sel === '.modal-backdrop' ? [{ dataset: { noEscape: '1' } }] : []),
    querySelector: () => null,
  };
  const rAgree = await handleBackButton({
    app: { editors: [], opening: new Set() },
    doc: agreeDoc,
    exitApp: () => { exited++; },
    retryDelayMs: 0,
  });
  assert.equal(rAgree, 'exit');
  assert.equal(exited, 1);

  // 2. While "Opening…" at library root, back must NOT exit.
  const openingApp = { editors: [], opening: new Set(['Physics']), active: null, library: { folder: '' } };
  const emptyDoc = { querySelectorAll: () => [], querySelector: () => null };
  const rLoad = await handleBackButton({
    app: openingApp,
    doc: emptyDoc,
    exitApp: () => { exited++; },
    retryDelayMs: 0,
  });
  assert.equal(rLoad, 'loading');
  assert.equal(exited, 1);

  // 3. Flush failure at library root asks confirmExit: cancel keeps app open, confirm exits.
  let flushAttempts = 0;
  const failingApp = {
    editors: [{ editor: { async flush() { flushAttempts++; throw new Error('disk full'); } } }],
    opening: new Set(),
    active: null,
    library: { folder: '' },
  };
  let seenErr = null;
  const rCancel = await handleBackButton({
    app: failingApp,
    doc: emptyDoc,
    confirmExit: async (err) => { seenErr = err; return false; },
    exitApp: () => { exited++; },
    retryDelayMs: 0,
  });
  assert.equal(rCancel, 'exit-canceled');
  assert.equal(exited, 1);
  assert.equal(flushAttempts, 2); // initial + 1 retry
  assert.match(seenErr.message, /disk full/);

  const rDiscard = await handleBackButton({
    app: failingApp,
    doc: emptyDoc,
    confirmExit: async () => true,
    exitApp: () => { exited++; },
    retryDelayMs: 0,
  });
  assert.equal(rDiscard, 'exit');
  assert.equal(exited, 2);
});

test('createLocalApi + Capacitor platform persists notebooks, shares PDFs, and enforces 100 MiB import cap', async () => {
  const { createCapacitorShareHandler } = await loadBridge();
  const { createLocalApi } = await loadApiLocal();
  const fakeFs = createFakeCapacitorFilesystem();
  const snFiles = createFakeSnFiles(fakeFs);
  const shared = [];
  const fakeShare = { async share(opts) { shared.push(opts); return {}; } };

  const platform = createCapacitorPlatform({ Filesystem: fakeFs, SnFiles: snFiles, directory: 'DATA', rootDir: 'library' });
  const statePlatform = createCapacitorPlatform({ Filesystem: fakeFs, SnFiles: snFiles, directory: 'DATA', rootDir: 'state' });
  const sharePdf = createCapacitorShareHandler({ Filesystem: fakeFs, Share: fakeShare });

  let nextPick = [];
  const { api, dispose } = await createLocalApi({
    platform,
    stateFs: statePlatform.fs,
    platformName: 'android',
    libraryLabel: 'On-device storage',
    capabilities: androidCapabilities(),
    sharePdf,
    pickFiles: async () => nextPick,
  });

  try {
    const info = await api.info();
    assert.equal(info.platform, 'android');
    assert.equal(info.libraryRoot, 'On-device storage');
    assert.equal(info.capabilities.send, true);

    const rel = await api.createNotebook('', { title: 'Physics' });
    await api.writePage(rel, 'p1', { strokes: [{ id: 's1', tool: 'pen', color: '#000', width: 2, pts: [[10, 10], [50, 50]] }] });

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

    // Import size cap rejects a single PDF over 100 MiB and a multi-file selection whose total exceeds 100 MiB.
    nextPick = [{ name: 'HugeTextbook.pdf', bytes: new Uint8Array(100 * 1024 * 1024 + 1) }];
    await assert.rejects(api.importDialog(''), /HugeTextbook\.pdf.*100 MiB/);
    await assert.rejects(api.addSourceDialog(rel), /HugeTextbook\.pdf.*100 MiB/);

    // Multi-file total > 100 MiB (two 60 MiB files) must be rejected before writing either file.
    const countBefore = (await api.list('')).notebooks.length;
    nextPick = [
      { name: 'Part1.pdf', size: 60 * 1024 * 1024, readBytes: async () => { throw new Error('should not read over-cap batch'); } },
      { name: 'Part2.pdf', size: 60 * 1024 * 1024, readBytes: async () => { throw new Error('should not read over-cap batch'); } },
    ];
    await assert.rejects(api.importDialog(''), /100 MiB/);
    assert.equal((await api.list('')).notebooks.length, countBefore);

    // Multi-file selection within the cap is read sequentially (one file at a time, not Promise.all).
    const readEvents = [];
    const samplePdf = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55, 10]);
    nextPick = [
      {
        name: 'SeqA.pdf',
        size: samplePdf.length,
        async readBytes() {
          readEvents.push('read-A');
          return samplePdf;
        },
      },
      {
        name: 'SeqB.pdf',
        size: samplePdf.length,
        async readBytes() {
          // By the time B is read, A must already be written to the library.
          assert.ok(dataBucket.files.has('library/SeqA/source.pdf'), 'first file written before reading second');
          readEvents.push('read-B');
          return samplePdf;
        },
      },
    ];
    const imported = await api.importDialog('');
    assert.equal(imported.length, 2);
    assert.deepEqual(readEvents, ['read-A', 'read-B']);
  } finally {
    dispose();
  }
});

test('flushAppWork and handleBackButton await an in-progress settings write even when debounce is no longer pending', async () => {
  const { flushAppWork, handleBackButton } = await loadBridge();
  const { debounce } = await import('../../../src/renderer/ui.js');

  let resolveWrite;
  let writeFinished = false;
  const saveSettings = debounce(() => new Promise((resolve) => {
    resolveWrite = () => { writeFinished = true; resolve(); };
  }), 5);

  // Trigger debounce and wait for the timer to fire so isPending() becomes false
  // while the async settings write is still in flight.
  saveSettings();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(saveSettings.isPending(), false);
  assert.equal(writeFinished, false);

  let exited = false;
  const emptyDoc = { querySelectorAll: () => [], querySelector: () => null };
  const exitPromise = handleBackButton({
    app: { editors: [], opening: new Set(), active: null, library: { folder: '' }, saveSettings },
    doc: emptyDoc,
    exitApp: () => { exited = true; },
    retryDelayMs: 0,
  });

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(exited, false, 'must not exit while settings write is still in progress');

  resolveWrite();
  assert.equal(await exitPromise, 'exit');
  assert.equal(writeFinished, true);
  assert.equal(exited, true);

  // If an in-progress settings write rejects, flushAppWork must surface that error.
  let rejectInFlight;
  const failingInFlight = debounce(() => new Promise((_, reject) => { rejectInFlight = reject; }), 5);
  failingInFlight();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(failingInFlight.isPending(), false);
  const flushP = flushAppWork({ editors: [], saveSettings: failingInFlight });
  rejectInFlight(new Error('ENOSPC settings'));
  await assert.rejects(flushP, /ENOSPC settings/);
});

test('defaultPickFiles enforces total maxBytes across multiple files and defers reading bytes', async () => {
  const { defaultPickFiles } = await loadApiLocal();
  const prevDoc = globalThis.document;
  let lastInput = null;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'input');
      const listeners = new Map();
      const el = {
        style: {},
        files: [],
        addEventListener(ev, fn) { listeners.set(ev, fn); },
        remove() { el.removed = true; },
        click() { el.clicked = true; },
        trigger(ev) { const fn = listeners.get(ev); if (fn) fn(); },
      };
      lastInput = el;
      return el;
    },
    body: { append() {} },
  };
  try {
    // Two 60 MiB files exceed a 100 MiB cap together without reading either file's bytes.
    const cap = 100 * 1024 * 1024;
    const p1 = defaultPickFiles({ accept: '.pdf', multiple: true, maxBytes: cap });
    lastInput.files = [
      { name: 'A.pdf', size: 60 * 1024 * 1024, async arrayBuffer() { throw new Error('must not read'); } },
      { name: 'B.pdf', size: 60 * 1024 * 1024, async arrayBuffer() { throw new Error('must not read'); } },
    ];
    lastInput.trigger('change');
    await assert.rejects(p1, /100 MiB/);

    // Two small files return lazy readers (arrayBuffer is not called until readBytes()).
    let reads = 0;
    const p2 = defaultPickFiles({ accept: '.pdf', multiple: true, maxBytes: cap });
    lastInput.files = [
      { name: 'One.pdf', size: 4, async arrayBuffer() { reads++; return new Uint8Array([1, 2, 3, 4]).buffer; } },
      { name: 'Two.pdf', size: 3, async arrayBuffer() { reads++; return new Uint8Array([5, 6, 7]).buffer; } },
    ];
    lastInput.trigger('change');
    const picked = await p2;
    assert.equal(picked.length, 2);
    assert.equal(reads, 0, 'bytes must not be eagerly read in Promise.all');
    assert.deepEqual([...await picked[0].readBytes()], [1, 2, 3, 4]);
    assert.equal(reads, 1);
    assert.deepEqual([...await picked[1].readBytes()], [5, 6, 7]);
    assert.equal(reads, 2);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('closing the browser tab saves unsaved changes and asks only when a save has failed', async () => {
  const { installLifecycleFlush } = await loadBridge();
  let flushed = 0;
  const editor = { saveEl: { dataset: { state: 'saved' } }, async flush() { flushed++; } };
  const listeners = new Map();
  const win = { addEventListener(ev, fn) { listeners.set(ev, fn); }, removeEventListener(ev) { listeners.delete(ev); } };
  const dispose = await installLifecycleFlush({ doc: null, win, getApp: () => ({ editors: [{ editor }] }) });
  const leave = (state) => {
    editor.saveEl.dataset.state = state;
    flushed = 0;
    const e = { prevented: false, preventDefault() { this.prevented = true; } };
    listeners.get('beforeunload')(e);
    return { asked: e.prevented, flushed };
  };
  assert.deepEqual(leave('saved'), { asked: false, flushed: 0 });
  // The save finishes on pagehide, so leaving is not held up.
  assert.deepEqual(leave('dirty'), { asked: false, flushed: 1 });
  assert.deepEqual(leave('saving'), { asked: false, flushed: 1 });
  assert.deepEqual(leave('error'), { asked: true, flushed: 1 });
  await dispose();
  assert.equal(listeners.size, 0);
});

test('flushAppWork lets every save finish before reporting a failed one', async () => {
  const { flushAppWork } = await loadBridge();
  let slowDone = false;
  const app = {
    editors: [
      { editor: { async flush() { throw new Error('disk full'); } } },
      { editor: { async flush() { await new Promise((r) => setTimeout(r, 10)); slowDone = true; } } },
    ],
  };
  await assert.rejects(flushAppWork(app), /disk full/);
  assert.equal(slowDone, true);
});
