'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createMemoryPlatform } = require('../../../src/platform/memory');
const { CAPABILITY_KEYS, allOffCapabilities } = require('../../../src/shared/capabilities');
const { libUrl, setLibUrlResolver, desktopLibUrl } = require('../../../src/shared/lib-url');

// Load ESM module dynamically (Node 22+ supports importing ESM from CJS).
async function loadApiLocal() {
  return import('../../../src/renderer/api-local.js');
}

// Extract top-level keys of window.api from preload.js (same contract as api-doc.test.js).
function preloadMethodNames() {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'src', 'main', 'preload.js'), 'utf8');
  const m = /exposeInMainWorld\(\s*(['"`])api\1\s*,\s*\{/.exec(src);
  assert.ok(m, 'preload.js api object not found');
  const names = [];
  let depth = 1;
  let expectKey = true;
  let i = m.index + m[0].length;
  while (i < src.length && depth > 0) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      const q = c;
      i++;
      while (i < src.length && src[i] !== q) i += src[i] === '\\' ? 2 : 1;
      i++;
      expectKey = false;
      continue;
    }
    if (depth === 1 && expectKey && /[A-Za-z_$]/.test(c)) {
      const id = /^[A-Za-z_$][\w$]*/.exec(src.slice(i))[0];
      let j = i + id.length;
      while (/\s/.test(src[j])) j++;
      if (src[j] === ':' || src[j] === '(' || src[j] === ',' || src[j] === '}') names.push(id);
      expectKey = false;
      i += id.length;
      continue;
    }
    if (c === '{' || c === '(' || c === '[') depth++;
    else if (c === '}' || c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 1) expectKey = true;
    i++;
  }
  return names;
}

function makeFakeBlobApi() {
  let seq = 0;
  const created = new Map(); // url -> { blob, revoked }
  const revoked = [];
  return {
    created,
    revoked,
    createObjectURL(blob) {
      const url = `blob:test/${++seq}`;
      created.set(url, { blob, revoked: false });
      return url;
    },
    revokeObjectURL(url) {
      revoked.push(url);
      const e = created.get(url);
      if (e) e.revoked = true;
    },
  };
}

test.afterEach(() => {
  setLibUrlResolver(null);
});

test('api-local exposes every method from preload.js', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({ platform, blobUrlApi: blobs });
  try {
    const expected = preloadMethodNames();
    const missing = expected.filter((k) => typeof api[k] !== 'function');
    assert.deepEqual(missing, [], `Missing methods on api-local: ${missing.join(', ')}`);
  } finally {
    dispose();
  }
});

test('info() reports all desktop capabilities off and keeps Pro and agreement fields', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const state = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({
    platform,
    stateFs: state.fs,
    version: '1.8.0',
    blobUrlApi: blobs,
  });
  try {
    const info = await api.info();
    assert.equal(info.version, '1.8.0');
    assert.equal(info.platform, 'web');
    assert.deepEqual(info.capabilities, allOffCapabilities());
    for (const k of CAPABILITY_KEYS) assert.equal(info.capabilities[k], false);
    assert.deepEqual(info.pro, { pro: false, reason: 'no key' });
    assert.equal(info.test, false);
    assert.equal(info.agreementTest, false);
    assert.deepEqual(info.settings, {});

    // Settings merge, shortcut validation and persistence
    const saved = await api.setSettings({ agreement: 1, theme: 'dark', lang: 'en' });
    assert.equal(saved.agreement, 1);
    assert.equal(saved.theme, 'dark');
    const info2 = await api.info();
    assert.equal(info2.settings.agreement, 1);
    assert.equal(info2.settings.theme, 'dark');

    // Invalid shortcut binding is rejected without corrupting saved settings
    await assert.rejects(() => api.setSettings({ keys: { pen: 'not-a-valid-key-combo' } }), /Invalid keyboard shortcuts/i);
    assert.equal((await api.info()).settings.keys, undefined);
  } finally {
    dispose();
  }

  // Reloading against the same stateFs restores saved settings
  const { api: api2, dispose: dispose2 } = await createLocalApi({
    platform,
    stateFs: state.fs,
    version: '1.8.0',
    blobUrlApi: blobs,
  });
  try {
    const reloaded = await api2.info();
    assert.equal(reloaded.settings.agreement, 1);
    assert.equal(reloaded.settings.theme, 'dark');
  } finally {
    dispose2();
  }
});

test('library CRUD, pages, text, OCR, assets, covers and chat history run on platform adapter', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const state = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const pickedImages = [{ name: 'photo.png', bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]) }];
  const pickedPdfs = [{ name: 'lecture.pdf', bytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52]) }];

  const { api, dispose } = await createLocalApi({
    platform,
    stateFs: state.fs,
    blobUrlApi: blobs,
    pickFiles: async ({ accept }) => (accept.includes('pdf') ? pickedPdfs : pickedImages),
  });
  try {
    const folder = await api.createFolder('', 'Math');
    assert.equal(folder, 'Math');
    const nbRel = await api.createNotebook(folder, { title: 'Algebra', paper: 'grid', pageCount: 2 });
    assert.equal(nbRel, 'Math/Algebra');

    const listed = await api.list('Math');
    assert.equal(listed.notebooks.length, 1);
    assert.equal(listed.notebooks[0].title, 'Algebra');
    assert.equal((await api.allFolders()).length, 2);

    const nb = await api.readNotebook(nbRel);
    assert.equal(nb.pages.length, 2);
    const pid = nb.pages[0].id;

    // Write page with stroke + text + image asset
    const imgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 8, 7]);
    const assetName = await api.writeAsset(nbRel, imgBytes, 'png');
    assert.match(assetName, /^assets\/[a-f0-9]{20}\.png$/);

    await api.writePage(nbRel, pid, {
      strokes: [{ id: 's1', t: 'pen', c: '#000', w: 2, p: [10, 10, 0.5, 20, 20, 0.5] }],
      texts: [{ id: 't1', x: 50, y: 60, w: 200, fs: 16, c: '#222', text: 'Hello web' }],
      items: [{ id: 'i1', type: 'img', x: 100, y: 120, w: 80, h: 60, src: assetName }],
    });
    const pages = await api.readPages(nbRel);
    assert.equal(pages[pid].strokes.length, 1);
    assert.equal(pages[pid].texts[0].text, 'Hello web');
    assert.equal(pages[pid].items[0].src, assetName);

    // Text & OCR indexes
    await api.writeText(nbRel, { pages: { 1: 'alpha' } }, 'main');
    assert.deepEqual(await api.readText(nbRel, 'main'), { pages: { 1: 'alpha' } });
    await api.writeOcr(nbRel, { pages: { 1: { lines: [] } } }, 'main');
    assert.deepEqual(await api.readOcr(nbRel, 'main'), { pages: { 1: { lines: [] } } });

    // Pick images & import PDF dialog
    const imgs = await api.pickImages();
    assert.equal(imgs.length, 1);
    assert.equal(imgs[0].name, 'photo.png');
    const imported = await api.importDialog('');
    assert.deepEqual(imported, ['lecture']);
    const importedNb = await api.readNotebook('lecture');
    assert.equal(importedNb.hasPdf, true);

    // Add extra PDF source
    const extraSrc = await api.addSourceDialog(nbRel);
    assert.equal(extraSrc.name, 'lecture.pdf');
    assert.match(extraSrc.file, /^sources\/[a-f0-9]+\.pdf$/);

    // Rename, duplicate, move, trash
    const renamed = await api.rename(nbRel, 'Linear Algebra');
    assert.equal(renamed, 'Math/Linear Algebra');
    const dup = await api.duplicate(renamed);
    assert.match(dup, /^Math\/Linear Algebra copy/);
    const moved = await api.move(dup, '');
    assert.equal(moved, path.posix.basename(dup));
    await api.trash(moved);
    assert.equal((await api.list('')).notebooks.some((n) => n.path === moved), false);

    // Chat history
    await api.chatSave({ id: 'c1', title: 'First', notebook: { path: renamed, title: 'Linear Algebra' }, messages: [{ role: 'user', text: 'hi' }] });
    assert.equal((await api.chatList()).length, 1);
    assert.equal((await api.chatGet('c1')).messages[0].text, 'hi');
    await api.chatDelete('c1');
    assert.equal(await api.chatGet('c1'), null);
  } finally {
    dispose();
  }
});

test('setLibUrlResolver serves blob URLs for assets, covers, PDFs and fonts and revokes unused URLs', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({
    platform,
    blobUrlApi: blobs,
    maxBlobEntries: 3,
  });
  try {
    const nbRel = await api.createNotebook('', { title: 'Media', paper: 'blank', pageCount: 1 });

    // Asset blob URL available synchronously right after writeAsset
    const a1 = await api.writeAsset(nbRel, new Uint8Array([1, 2, 3, 4]), 'png');
    const u1 = libUrl(nbRel, a1, { rawFile: true });
    assert.match(u1, /^blob:test\//);
    assert.equal(blobs.created.get(u1).blob.type, 'image/png');

    // Overwriting cover revokes the previous cover blob URL
    await api.writeCover(nbRel, new Uint8Array([10, 20, 30]));
    const cover1 = libUrl(nbRel, 'cover.png', { v: 1 });
    assert.match(cover1, /^blob:test\//);
    await api.writeCover(nbRel, new Uint8Array([40, 50, 60]));
    const cover2 = libUrl(nbRel, 'cover.png', { v: 2 });
    assert.notEqual(cover2, cover1);
    assert.ok(blobs.revoked.includes(cover1), 'old cover blob URL must be revoked on overwrite');

    // User fonts served via blob URL and removed font URL is revoked
    await platform.fs.writeAtomic('.fonts/Custom.ttf', new Uint8Array([0, 1, 0, 0]));
    const fonts = await api.listFonts();
    assert.deepEqual(fonts, ['Custom.ttf']);
    const fontUrl = libUrl('.fonts', 'Custom.ttf');
    assert.match(fontUrl, /^blob:test\//);

    // LRU cap (maxBlobEntries = 3): writing two more assets evicts the oldest entry
    const a2 = await api.writeAsset(nbRel, new Uint8Array([5, 6, 7, 8]), 'png');
    const a3 = await api.writeAsset(nbRel, new Uint8Array([9, 10, 11, 12]), 'png');
    assert.match(libUrl(nbRel, a2, { rawFile: true }), /^blob:test\//);
    assert.match(libUrl(nbRel, a3, { rawFile: true }), /^blob:test\//);
    assert.ok(blobs.revoked.length >= 2, 'LRU eviction must revoke evicted blob URLs');

    // Re-reading notebook pages re-warms asset blob URLs (as happens after a reload)
    const nb = await api.readNotebook(nbRel);
    await api.writePage(nbRel, nb.pages[0].id, {
      strokes: [],
      texts: [],
      items: [{ id: 'p1', type: 'img', x: 0, y: 0, w: 10, h: 10, src: a1 }],
    });
    await api.readPages(nbRel);
    const u1Again = libUrl(nbRel, a1, { rawFile: true });
    assert.match(u1Again, /^blob:test\//);

    // Trashing the notebook revokes its active blob URLs
    await api.trash(nbRel);
    assert.ok(blobs.revoked.includes(u1Again), 'trashing notebook must revoke its blob URLs');
  } finally {
    dispose();
  }

  // dispose() restores desktop libUrl resolver and revokes any remaining URLs
  for (const [, entry] of blobs.created) {
    assert.equal(entry.revoked, true, 'every created blob URL must be revoked after dispose');
  }
  assert.equal(libUrl('Book', 'source.pdf'), desktopLibUrl('Book', 'source.pdf'));
});

test('BlobUrlStore revokes by byte budget and when cloudOpenNotebooks closes a notebook', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({
    platform,
    blobUrlApi: blobs,
    maxBlobEntries: 100,
    maxBlobBytes: 12,
  });
  try {
    const nb = await api.createNotebook('', { title: 'Budget', paper: 'blank', pageCount: 1 });
    const a1 = await api.writeAsset(nb, new Uint8Array(8).fill(1), 'png');
    const u1 = libUrl(nb, a1, { rawFile: true });
    const a2 = await api.writeAsset(nb, new Uint8Array(8).fill(2), 'png');
    const u2 = libUrl(nb, a2, { rawFile: true });
    assert.ok(blobs.revoked.includes(u1), 'exceeding maxBlobBytes must evict oldest blob URL');
    assert.equal(blobs.created.get(u2).revoked, false);

    // Opening then closing a notebook via cloudOpenNotebooks revokes its non-cover blob URLs
    await api.cloudOpenNotebooks([nb]);
    await api.cloudOpenNotebooks([]);
    assert.ok(blobs.revoked.includes(u2), 'closing notebook must revoke its asset blob URL');
  } finally {
    dispose();
  }
});

test('Drive sync open-notebook lists do not unpin notebooks the editor is still preparing', async () => {
  const { createLocalApi } = await loadApiLocal();
  const { setOpenLibNotebooks } = await import('../../../src/renderer/lib-url.js');
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({ platform: createMemoryPlatform(), blobUrlApi: blobs });
  try {
    const nb = await api.createNotebook('', { title: 'Preparing', paper: 'blank', pageCount: 1 });
    const url = libUrl(nb, await api.writeAsset(nb, new Uint8Array(4).fill(7), 'png'), { rawFile: true });
    setOpenLibNotebooks([nb]); // the editor pins open and preparing notebooks
    await api.cloudOpenNotebooks([]); // sync only knows the open ones
    assert.equal(blobs.created.get(url).revoked, false, 'a preparing notebook keeps its blob URLs');
    setOpenLibNotebooks([]);
    assert.equal(blobs.created.get(url).revoked, true);
  } finally {
    dispose();
  }
});

test('browser export rejects oversized PDF sources before reading any source bytes', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const { PDFDocument } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = await pdf.save();
  const { api, dispose } = await createLocalApi({
    platform,
    blobUrlApi: makeFakeBlobApi(),
    pickFiles: async () => [{ name: 'Scan.pdf', bytes }],
  });
  try {
    const [rel] = await api.importDialog('');
    const extra = await api.addSourceDialog(rel);
    const nb = await api.readNotebook(rel);
    nb.sources[extra.id] = extra;
    nb.pages = [
      { id: 'pg1aaaaa', kind: 'pdf', pdfPage: 1, w: 600, h: 800 },
      { id: 'pg2aaaaa', kind: 'pdf', src: extra.id, pdfPage: 1, w: 600, h: 800 },
    ];
    await api.writeNotebook(rel, nb);

    const { stat, readFile } = platform.fs;
    const sourcePaths = new Set([`${rel}/source.pdf`, `${rel}/${extra.file}`]);
    const sourceReads = [];
    platform.fs.stat = async (file) => sourcePaths.has(file) ? { size: 26 * 1024 * 1024 } : stat(file);
    platform.fs.readFile = (file) => {
      if (sourcePaths.has(file)) sourceReads.push(file);
      return readFile(file);
    };
    await assert.rejects(api.exportPdf(rel, null), /browser.*50 MiB/i);
    assert.deepEqual(sourceReads, []);
  } finally {
    dispose();
  }
});

test('BlobUrlStore pins open notebook PDF and page images against small LRU budget and releases on teardown', async () => {
  const { createLocalApi } = await loadApiLocal();
  const libUrlRenderer = await import('../../../src/renderer/lib-url.js');
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const pdfBytes = new Uint8Array(48).fill(7);
  const { api, dispose } = await createLocalApi({
    platform,
    blobUrlApi: blobs,
    maxBlobEntries: 2,
    maxBlobBytes: 64,
    pickFiles: async () => [{ name: 'Scan.pdf', bytes: pdfBytes }],
  });
  try {
    // Another notebook with a cover (unpinned)
    const otherNb = await api.createNotebook('', { title: 'Other', paper: 'blank', pageCount: 1 });
    await api.writeCover(otherNb, new Uint8Array(32).fill(9));
    const otherCover = libUrl(otherNb, 'cover.png', { v: 1 });
    assert.match(otherCover, /^blob:test\//);

    // Import PDF notebook and attach two large page images that exceed maxBlobBytes & maxBlobEntries.
    const [pdfRel] = await api.importDialog('');
    const nb = await api.readNotebook(pdfRel);
    nb.pages = [{ id: 'pg1aaaaa', kind: 'pdf', pdfPage: 1, w: 600, h: 800 }];
    await api.writeNotebook(pdfRel, nb);
    const img1 = await api.writeAsset(pdfRel, new Uint8Array(40).fill(1), 'png');
    const img2 = await api.writeAsset(pdfRel, new Uint8Array(40).fill(2), 'png');
    await api.writePage(pdfRel, 'pg1aaaaa', {
      strokes: [],
      texts: [],
      items: [
        { id: 'i1', type: 'img', x: 0, y: 0, w: 100, h: 100, src: img1 },
        { id: 'i2', type: 'img', x: 0, y: 120, w: 100, h: 100, src: img2 },
      ],
    });

    // Clear existing entries via a fresh session over the same platform (simulating reload).
    dispose();
    const blobs2 = makeFakeBlobApi();
    const { api: api2, dispose: dispose2 } = await createLocalApi({
      platform,
      blobUrlApi: blobs2,
      maxBlobEntries: 2,
      maxBlobBytes: 64,
    });
    try {
      // Unpinned cover from another notebook is loaded first.
      await api2.list('');
      const coverUrl = libUrl(otherNb, 'cover.png', { v: 1 });
      assert.match(coverUrl, /^blob:test\//);

      // Platform-independent open hook pins the notebook before loadDoc warms PDF + page images.
      assert.equal(typeof libUrlRenderer.setOpenLibNotebooks, 'function', 'lib-url.js must export setOpenLibNotebooks');
      libUrlRenderer.setOpenLibNotebooks([pdfRel]);

      await api2.readNotebook(pdfRel);
      const pdfUrl = libUrl(pdfRel, 'source.pdf');
      assert.match(pdfUrl, /^blob:test\//);

      // Warming page images exceeds both maxBlobEntries (2) and maxBlobBytes (64).
      await api2.readPages(pdfRel);
      const img1Url = libUrl(pdfRel, img1, { rawFile: true });
      const img2Url = libUrl(pdfRel, img2, { rawFile: true });

      // Pinned PDF and page image URLs must survive LRU eviction.
      assert.equal(libUrl(pdfRel, 'source.pdf'), pdfUrl, 'open PDF blob URL must not be evicted before pdf.js opens it');
      assert.equal(blobs2.created.get(pdfUrl).revoked, false, 'open PDF blob URL must not be revoked');
      assert.equal(blobs2.created.get(img1Url).revoked, false, 'open notebook image 1 must stay pinned');
      assert.equal(blobs2.created.get(img2Url).revoked, false, 'open notebook image 2 must stay pinned');
      // Unpinned cover from another notebook is evicted normally.
      assert.equal(blobs2.created.get(coverUrl).revoked, true, 'unpinned cover should be evicted under budget pressure');

      // Renaming while open keeps URLs pinned under the new path.
      const renamedRel = await api2.rename(pdfRel, 'Scan Renamed');
      libUrlRenderer.setOpenLibNotebooks([renamedRel]);
      assert.equal(libUrl(renamedRel, 'source.pdf'), pdfUrl);
      assert.equal(blobs2.created.get(pdfUrl).revoked, false);

      // Editor teardown unpins and revokes the closed notebook's PDF and asset URLs.
      libUrlRenderer.setOpenLibNotebooks([]);
      assert.equal(blobs2.created.get(pdfUrl).revoked, true, 'PDF URL must be revoked on editor teardown');
      assert.equal(blobs2.created.get(img1Url).revoked, true, 'image 1 URL must be revoked on editor teardown');
      assert.equal(blobs2.created.get(img2Url).revoked, true, 'image 2 URL must be revoked on editor teardown');
    } finally {
      dispose2();
    }
  } finally {
    dispose();
  }
});

test('stubbed desktop-only, later and gap methods behave safely as renderer expects', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({ platform, blobUrlApi: blobs });
  try {
    // Harmless empty-value stubs called during startup / UI rendering
    assert.equal(await api.startupReport(), null);
    assert.equal(await api.notices(), '');
    assert.equal(await api.getUpdate(), null);
    assert.deepEqual(await api.extPending(), []);
    assert.equal(await api.extPath('x'), null);
    assert.deepEqual(await api.extWriteAll(), []);
    assert.equal(await api.extPickFill(), null);
    assert.deepEqual(await api.formFields('x'), []);
    assert.deepEqual(await api.sigList(), []);
    assert.equal(await api.screenPixel(0, 0), null);
    assert.deepEqual(await api.clipboardFiles(), []);
    assert.equal(api.pathForFile({ name: 'a.pdf' }), '');
    assert.deepEqual(await api.inkRecognizers(), []);
    assert.deepEqual(await api.backupList('x'), []);
    assert.deepEqual(await api.backupSnapshotNow(), { saved: [] });
    assert.equal((await api.ocrStatus()).installed, false);
    assert.equal((await api.chatInfo()).found, false);
    assert.equal((await api.speechStatus()).supported, false);
    assert.deepEqual((await api.speechModels()).models, []);
    assert.deepEqual((await api.aiInfo()).keys, {});
    assert.equal(await api.studyState(), null);
    assert.equal(await api.readerPick(), null);
    assert.equal(typeof (await api.showLibraryFolder()), 'string');
    assert.equal(typeof (await api.backupOpenFolder()), 'string');
    const mcpRes = await api.mcpTest();
    assert.ok(Array.isArray(mcpRes.files));
    assert.equal(mcpRes.pipe, false);

    // Event listeners register without throwing
    for (const ev of [
      'onBeforeClose', 'onOpenFile', 'onUpdate', 'onUpdateProgress',
      'onExtConflict', 'onExtError', 'onCloudStatus', 'onCloudRequestSync',
      'onLibraryChanged', 'onChatEvent', 'onSpeechProgress', 'onReaderZone',
      'onReaderState', 'onReaderDocked', 'onReaderUndocked', 'onStudyState',
      'onStudyPaused', 'onStudyHotkey', 'onStudyError', 'onStudyDone',
      'onSnipRect', 'onSnipImage', 'onMcpCall',
    ]) {
      assert.doesNotThrow(() => api[ev](() => {}), ev);
    }

    // chatSend emits a done-error event instead of causing an unhandled rejection
    const chatEvents = [];
    api.onChatEvent((id, ev) => chatEvents.push([id, ev]));
    assert.equal(await api.chatSend('run-1', { prompt: 'hi' }), false);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(chatEvents.length, 1);
    assert.equal(chatEvents[0][0], 'run-1');
    assert.equal(chatEvents[0][1].kind, 'done');
    assert.match(chatEvents[0][1].error, /not supported/i);

    // Gaps & unsupported actions reject with a clear error message
    for (const fn of [
      () => api.chooseLibrary(),
      () => api.send('nb', null, 'mail', ''),
      () => api.removeBackground(new Uint8Array([1])),
      () => api.cloudSignIn(),
      () => api.cloudSync(),
      () => api.aiRequest({}, {}),
      () => api.speechTranscribe(new Float32Array(10), {}),
      () => api.stickerPack('pack'),
      () => api.exportBackup(),
    ]) {
      await assert.rejects(fn, /not supported/i);
    }
  } finally {
    dispose();
  }
});

test('web trash moves notebooks and folders into hidden .trash/, supports restore with collision avoidance and emptying', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({ platform, blobUrlApi: blobs });
  try {
    assert.equal(typeof api.listTrash, 'function', 'api-local must expose listTrash');
    assert.equal(typeof api.restoreTrash, 'function', 'api-local must expose restoreTrash');
    assert.equal(typeof api.deleteTrashItem, 'function', 'api-local must expose deleteTrashItem');
    assert.equal(typeof api.emptyTrash, 'function', 'api-local must expose emptyTrash');

    const folder = await api.createFolder('', 'Math');
    const nbRel = await api.createNotebook(folder, { title: 'Algebra', paper: 'lined', pageCount: 1 });
    const nb = await api.readNotebook(nbRel);
    const pid = nb.pages[0].id;
    const asset = await api.writeAsset(nbRel, new Uint8Array([1, 2, 3, 4]), 'png');
    await api.writePage(nbRel, pid, {
      strokes: [],
      texts: [{ id: 't1', x: 10, y: 10, w: 100, fs: 14, c: '#000', text: 'Keep me' }],
      items: [{ id: 'i1', type: 'img', x: 0, y: 0, w: 20, h: 20, src: asset }],
    });

    // Move notebook to hidden .trash/
    await api.trash(nbRel);
    assert.deepEqual((await api.list('Math')).notebooks, []);
    assert.equal((await api.list('')).folders.some((f) => f.name.startsWith('.')), false, '.trash must stay hidden from library listing');
    assert.equal((await api.allFolders()).some((f) => f.path.includes('.trash')), false, '.trash must stay hidden from allFolders');

    const trashed = await api.listTrash();
    assert.equal(trashed.length, 1);
    assert.equal(trashed[0].originalPath, 'Math/Algebra');
    assert.equal(trashed[0].title, 'Algebra');
    assert.equal(trashed[0].isFolder, false);

    // Create a replacement notebook at the same path to verify restore avoids overwriting it.
    await api.createNotebook(folder, { title: 'Algebra', paper: 'blank', pageCount: 1 });
    const restoredPath = await api.restoreTrash(trashed[0].id);
    assert.equal(restoredPath, 'Math/Algebra (2)');
    assert.deepEqual(await api.listTrash(), []);
    const restoredPages = await api.readPages(restoredPath);
    assert.equal(restoredPages[pid].texts[0].text, 'Keep me');
    assert.deepEqual(await platform.fs.readFile(`${restoredPath}/${asset}`), new Uint8Array([1, 2, 3, 4]));

    // Trash an entire folder, delete a single item or emptyTrash permanently.
    await api.trash('Math');
    const trashedFolder = await api.listTrash();
    assert.equal(trashedFolder.length, 1);
    assert.equal(trashedFolder[0].isFolder, true);
    assert.equal(trashedFolder[0].originalPath, 'Math');

    // Restore the folder back to its exact original path.
    const restoredFolder = await api.restoreTrash(trashedFolder[0].id);
    assert.equal(restoredFolder, 'Math');
    assert.equal((await api.list('Math')).notebooks.length, 2);

    // Trash two items, permanently delete one, then empty the rest.
    await api.trash('Math/Algebra');
    await api.trash('Math/Algebra (2)');
    const two = await api.listTrash();
    assert.equal(two.length, 2);
    await api.deleteTrashItem(two[0].id);
    assert.equal((await api.listTrash()).length, 1);
    await api.emptyTrash();
    assert.deepEqual(await api.listTrash(), []);
    assert.equal(await platform.fs.stat('.trash'), null);

    // Reject path traversal in trash IDs and rejecting trashing root.
    await assert.rejects(() => api.trash(''), /root/i);
    await assert.rejects(() => api.restoreTrash('../evil'), /Invalid trash/i);
    await assert.rejects(() => api.deleteTrashItem('../evil'), /Invalid trash/i);
  } finally {
    dispose();
  }
});

test('emptyTrash and deleteTrashItem only remove valid trash entries and dot-prefixed names sanitize to visible folders', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const blobs = makeFakeBlobApi();
  const { api, dispose } = await createLocalApi({ platform, blobUrlApi: blobs });
  try {
    // 1. Dot-prefixed folder and notebook names sanitize to visible directory names (never colliding with .trash)
    //    while notebooks keep the user's title.
    const trashNamedFolder = await api.createFolder('', '.trash');
    assert.equal(trashNamedFolder, 'trash');
    const nbRel = await api.createNotebook(trashNamedFolder, { title: '.NET', paper: 'lined', pageCount: 1 });
    assert.equal(nbRel, 'trash/NET');
    assert.equal((await api.readNotebook(nbRel)).title, '.NET');
    const renamedNb = await api.rename(nbRel, '.NET 9');
    assert.equal(renamedNb, 'trash/NET 9');
    assert.equal((await api.readNotebook(renamedNb)).title, '.NET 9');
    const renamedFolder = await api.rename(trashNamedFolder, '.archive');
    assert.equal(renamedFolder, 'archive');
    assert.equal((await api.list('archive')).notebooks.length, 1);
    assert.equal(await platform.fs.stat('.trash'), null, 'sanitized dot names must never create hidden .trash');

    // 2. Even if foreign data already exists under .trash/ (e.g. a non-trash notebook or mismatched meta.json),
    //    listTrash(), deleteTrashItem(), and emptyTrash() must leave it untouched.
    await platform.fs.writeAtomic('.trash/UserNotebook/notebook.json', JSON.stringify({ title: 'UserNotebook', pages: [] }));
    await platform.fs.writeAtomic('.trash/stray.txt', 'do-not-delete');
    await platform.fs.writeAtomic('.trash/badmeta/item/notebook.json', JSON.stringify({ title: 'BadMeta', pages: [] }));
    await platform.fs.writeAtomic('.trash/badmeta/meta.json', JSON.stringify({ id: 'wrong-id', name: 'BadMeta', originalPath: 'BadMeta' }));

    const doomed = await api.createNotebook('', { title: 'ActuallyTrashed', paper: 'blank', pageCount: 1 });
    await api.trash(doomed);

    const listed = await api.listTrash();
    assert.equal(listed.length, 1, 'listTrash must only list entries created by trash() with matching meta.json id');
    assert.equal(listed[0].title, 'ActuallyTrashed');

    // deleteTrashItem must refuse to remove non-trash entries under .trash/.
    await assert.rejects(() => api.deleteTrashItem('UserNotebook'), { code: 'ENOENT' });
    await assert.rejects(() => api.deleteTrashItem('badmeta'), { code: 'ENOENT' });
    assert.ok(await platform.fs.stat('.trash/UserNotebook/notebook.json'));
    assert.ok(await platform.fs.stat('.trash/badmeta/item/notebook.json'));

    // emptyTrash must only delete the valid trashed entry and leave all foreign files/notebooks intact.
    await api.emptyTrash();
    assert.deepEqual(await api.listTrash(), []);
    assert.equal(await platform.fs.stat(`.trash/${listed[0].id}`), null, 'valid trashed entry must be removed');
    assert.ok(await platform.fs.stat('.trash/UserNotebook/notebook.json'), 'foreign notebook in .trash/ must not be deleted');
    assert.equal(await platform.fs.readText('.trash/stray.txt'), 'do-not-delete');
    assert.ok(await platform.fs.stat('.trash/badmeta/item/notebook.json'), 'entry with mismatched meta.id must not be deleted');
  } finally {
    dispose();
  }
});

test('web Pro is locked by default (like stable build without a key) and opt-in via proOpen', async () => {
  const { createLocalApi } = await loadApiLocal();
  const blobs = makeFakeBlobApi();

  // Default (no proOpen): locked even if version looks like a prerelease.
  const locked = await createLocalApi({
    platform: createMemoryPlatform(),
    version: '1.9.0-beta.1',
    blobUrlApi: blobs,
  });
  try {
    assert.deepEqual((await locked.api.info()).pro, { pro: false, reason: 'no key' });
    assert.deepEqual(await locked.api.setProKey('bad-key'), { pro: false, reason: 'not a StudyNotes Pro key' });
    assert.deepEqual(await locked.api.setProKey(''), { pro: false, reason: 'no key' });
  } finally {
    locked.dispose();
  }

  // Opt-in test build flag opens Pro.
  const open = await createLocalApi({
    platform: createMemoryPlatform(),
    version: '1.8.0',
    proOpen: true,
    blobUrlApi: blobs,
  });
  try {
    assert.deepEqual((await open.api.info()).pro, { pro: true, reason: 'test build' });
    assert.deepEqual(await open.api.setProKey(''), { pro: true, reason: 'test build' });
  } finally {
    open.dispose();
  }
});

test('desktop index.html keeps font-src without blob:, and web build scopes font-src blob: at build time', () => {
  const { rewriteWebIndexHtml } = require('../../../scripts/build');
  assert.equal(typeof rewriteWebIndexHtml, 'function', 'scripts/build.js must export rewriteWebIndexHtml');
  const desktopHtml = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'src', 'renderer', 'index.html'), 'utf8');
  const desktopFontSrc = /font-src\s+[^;"]+/.exec(desktopHtml);
  assert.ok(desktopFontSrc, 'desktop index.html must declare font-src');
  assert.equal(desktopFontSrc[0].includes('blob:'), false, `desktop font-src must not include blob: (${desktopFontSrc[0]})`);

  const webHtml = rewriteWebIndexHtml(desktopHtml);
  const webFontSrc = /font-src\s+[^;"]+/.exec(webHtml);
  assert.ok(webFontSrc, 'web index.html must declare font-src');
  assert.equal(webFontSrc[0].includes('blob:'), true, `web font-src must include blob: (${webFontSrc[0]})`);
  assert.doesNotMatch(webHtml, /google/, 'no Google sources without a client id');
});

test('web build with a Google client id allows only Google sign-in and the Drive API in its CSP', async () => {
  const { rewriteWebIndexHtml, build } = require('../../../scripts/build');
  const desktopHtml = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'src', 'renderer', 'index.html'), 'utf8');
  const html = rewriteWebIndexHtml(desktopHtml, { googleClientId: 'web-client.apps.googleusercontent.com' });
  const csp = Object.fromEntries(/content="([^"]*)"/.exec(/<meta http-equiv="Content-Security-Policy"[^>]*>/.exec(html)[0])[1]
    .split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.ok(csp['script-src'].includes('https://accounts.google.com/gsi/client'));
  assert.ok(csp['style-src'].includes('https://accounts.google.com/gsi/style'));
  assert.deepEqual(csp['frame-src'], ["'self'", 'sn:', 'https://accounts.google.com/gsi/']);
  assert.ok(csp['connect-src'].includes('https://www.googleapis.com/drive/v3/'));
  assert.ok(csp['connect-src'].includes('https://www.googleapis.com/upload/drive/v3/'));
  assert.ok(!csp['connect-src'].includes('https://www.googleapis.com'), 'only the Drive API paths');
  assert.ok(csp['connect-src'].includes('https://accounts.google.com/gsi/'));
  assert.ok(csp['font-src'].includes('blob:'));
  const google = Object.values(csp).flat().filter((s) => /google/.test(s));
  assert.ok(google.every((s) => /^https:\/\/(accounts\.google\.com\/gsi\/|www\.googleapis\.com\/(upload\/)?drive\/v3\/)/.test(s)), google.join(' '));
  assert.doesNotMatch(desktopHtml, /google/, 'the desktop page stays unchanged');
  await assert.rejects(build({ web: true, outDir: path.join(require('node:os').tmpdir(), 'sn-never-built'), googleClientId: 'x"; alert(1)' }), /client id/);
});

test('installWebApi reloads on persisted pageshow (bfcache restore after pagehide cleanup)', async () => {
  const { installWebApi } = await loadApiLocal();
  const listeners = new Map();
  const prevWindow = globalThis.window;
  const prevLocation = globalThis.location;
  let reloadCalls = 0;

  globalThis.window = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set) set.delete(fn);
    },
  };
  globalThis.location = {
    reload() { reloadCalls++; },
  };

  let installed;
  try {
    installed = await installWebApi({
      indexedDB: null,
      blobUrlApi: makeFakeBlobApi(),
    });
    const emit = (type, ev) => {
      for (const fn of [...(listeners.get(type) || [])]) fn(ev);
    };
    // Initial non-persisted pageshow must NOT reload.
    emit('pageshow', { persisted: false });
    assert.equal(reloadCalls, 0);
    // Simulate bfcache: pagehide tears down, then persisted pageshow restores.
    emit('pagehide', { persisted: true });
    emit('pageshow', { persisted: true });
    assert.equal(reloadCalls, 1, 'persisted pageshow must trigger location.reload()');
  } finally {
    if (installed) installed.dispose();
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevLocation === undefined) delete globalThis.location;
    else globalThis.location = prevLocation;
  }
});

test('read-only mode skips view-only (.view.json) saves quietly while rejecting real edits with EROFS', async () => {
  const { createLocalApi } = await loadApiLocal();
  const base = createMemoryPlatform();
  const blobs = makeFakeBlobApi();

  // Seed a notebook while writable.
  const writer = await createLocalApi({ platform: base, blobUrlApi: blobs });
  const nbRel = await writer.api.createNotebook('', { title: 'ReadOnlyBook', paper: 'lined', pageCount: 2 });
  const origNb = await writer.api.readNotebook(nbRel);
  writer.dispose();

  // Wrap the same backing store as a read-only platform that rejects every write with EROFS.
  let writeAttempts = 0;
  const erofs = () => Object.assign(new Error('This browser cannot guarantee safe saving – StudyNotes opens read-only'), { code: 'EROFS' });
  const roPlatform = {
    ...base,
    readOnly: true,
    readOnlyReason: 'no-locks',
    fs: {
      readFile: (p) => base.fs.readFile(p),
      readText: (p) => base.fs.readText(p),
      list: (dir, opts) => base.fs.list(dir, opts),
      stat: (p) => base.fs.stat(p),
      md5File: (p) => base.fs.md5File(p),
      writeAtomic: async () => { writeAttempts++; throw erofs(); },
      mkdirp: async () => { writeAttempts++; throw erofs(); },
      mkdir: async () => { writeAttempts++; throw erofs(); },
      removeFile: async () => { writeAttempts++; throw erofs(); },
      removeEmptyDir: async () => { writeAttempts++; throw erofs(); },
      remove: async () => { writeAttempts++; throw erofs(); },
      rename: async () => { writeAttempts++; throw erofs(); },
      copy: async () => { writeAttempts++; throw erofs(); },
      batch: async () => { writeAttempts++; throw erofs(); },
    },
  };

  const ro = await createLocalApi({ platform: roPlatform, blobUrlApi: makeFakeBlobApi() });
  try {
    const nb = await ro.api.readNotebook(nbRel);
    // View-only update (page/zoom/scroll) must succeed quietly without touching fs.
    nb.view = { page: 1, y: 120, zoom: 1.5, fit: false };
    const mod = await ro.api.writeNotebook(nbRel, nb);
    assert.equal(mod, origNb.modified);
    assert.equal(writeAttempts, 0, 'view-only save in read-only mode must not attempt any fs write');

    // Real notebook content edit must still fail with EROFS.
    await assert.rejects(
      () => ro.api.writeNotebook(nbRel, { ...nb, title: 'Edited Title' }),
      { code: 'EROFS' }
    );

    // Real page edit must still fail with EROFS.
    await assert.rejects(
      () => ro.api.writePage(nbRel, nb.pages[0].id, {
        strokes: [{ id: 's1', t: 'pen', c: '#000', s: 2, p: [0, 0, 0.5, 10, 10, 0.5] }],
        texts: [],
        items: [],
      }),
      { code: 'EROFS' }
    );
  } finally {
    ro.dispose();
  }
});

test('ocrStatus and ocrRecognize use the shared OCR pool with the web model files', async () => {
  const { createLocalApi } = await loadApiLocal();
  const { createWebOcr, webSha256, webReaderCount } = await import('../../../src/renderer/web-ocr.js');
  const { OCR_MODELS } = require('../../../src/shared/ocr-pool');
  const assets = path.join(__dirname, '..', '..', '..', 'assets', 'ocr');
  const fetched = [];
  const started = [];
  const ocr = createWebOcr({
    base: new URL('https://app.test/build/'),
    max: 2,
    // the bundle serves assets/ocr as <base>ocr/ (scripts/build.js)
    fetchImpl: async (url) => {
      fetched.push(url);
      const name = url.replace('https://app.test/build/ocr/', '');
      const ok = name !== url && fs.existsSync(path.join(assets, name));
      return { ok, arrayBuffer: async () => fs.readFileSync(path.join(assets, name)) };
    },
    createWorker: (langs) => {
      started.push(langs.join('+'));
      return Promise.resolve({
        recognize: async (image) => ({ data: { blocks: [{ paragraphs: [{ lines: [{ text: `${image.length} bytes\n`, confidence: 90, bbox: {}, baseline: {}, words: [] }] }] }] } }),
        terminate: async () => {},
      });
    },
  });
  const { api, dispose } = await createLocalApi({ platform: createMemoryPlatform(), blobUrlApi: makeFakeBlobApi(), ocr });
  try {
    const st = await api.ocrStatus();
    assert.equal(st.installed, true);
    assert.deepEqual(st.langs, ['eng', 'deu', 'rus']);
    assert.equal(st.workers, 2);
    assert.deepEqual(fetched.sort(), OCR_MODELS.map((f) => `https://app.test/build/ocr/${f.file}`).sort());
    const lines = await api.ocrRecognize(new Uint8Array(5), ['deu', 'eng']);
    assert.equal(lines[0].text, '5 bytes');
    assert.deepEqual(started, ['deu+eng']);
    // Google's recognition stays desktop-only (capability googleOcr is off).
    assert.equal((await api.info()).capabilities.googleOcr, false);
    await assert.rejects(api.ocrGoogle([], 'de'), /not supported/);
  } finally {
    dispose();
  }
  // WebCrypto and Node agree; readers follow the device.
  const bytes = new TextEncoder().encode('StudyNotes');
  assert.equal(await webSha256(bytes), require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
  assert.equal(webReaderCount({ hardwareConcurrency: 8, deviceMemory: 8 }), 7);
  assert.equal(webReaderCount({ hardwareConcurrency: 8, deviceMemory: 1 }), 1);
  assert.equal(webReaderCount({}), 1);
});

test('the OCR worker only hands Tesseract model bytes that match their SHA-256', async () => {
  const { verifyingFetch } = await import('../../../src/renderer/ocr-model-fetch.js');
  const { OCR_MODELS } = require('../../../src/shared/ocr-pool');
  const { OCR_DATA_ERROR } = require('../../../src/shared/ocr-errors');
  const real = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'assets', 'ocr', 'deu.traineddata.gz'));
  const changed = Buffer.from(real);
  changed[changed.length - 1] ^= 1; // same size, one bit off
  let body = real;
  const seen = [];
  const fetchModel = verifyingFetch(async (url) => { seen.push(url); return new Response(url.endsWith('.gz') ? body : 'other'); }, OCR_MODELS);
  const url = 'https://app.test/ocr/deu.traineddata.gz';
  const ok = await fetchModel(url);
  assert.deepEqual(Buffer.from(await ok.arrayBuffer()), real);
  body = changed;
  await assert.rejects(fetchModel(url), { message: OCR_DATA_ERROR });
  body = real.subarray(1);
  await assert.rejects(fetchModel(url), { message: OCR_DATA_ERROR });
  assert.equal(await (await fetchModel('https://app.test/tesseract/core.js')).text(), 'other', 'other requests pass through');
  const missing = await verifyingFetch(async () => new Response('', { status: 404 }), OCR_MODELS)(url);
  assert.equal(missing.status, 404, 'a missing file stays a failed response');
  assert.equal(seen.length, 4);
});

test('the web model check has a deadline and retries a failed request on the next call', async () => {
  const { createWebOcr } = await import('../../../src/renderer/web-ocr.js');
  const { OCR_MODELS } = require('../../../src/shared/ocr-pool');
  const assets = path.join(__dirname, '..', '..', '..', 'assets', 'ocr');
  let now = 0;
  const timers = new Map();
  let seq = 0;
  const clock = {
    setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + ms }); return seq; },
    clearTimeout: (id) => timers.delete(id),
  };
  const tick = (ms) => {
    now += ms;
    for (const [id, t] of [...timers]) if (t.at <= now) { timers.delete(id); t.fn(); }
  };
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
  let mode = 'stall';
  const signals = [];
  const ocr = createWebOcr({
    base: new URL('https://app.test/'),
    max: 1,
    clock,
    fetchImpl: async (url, init) => {
      signals.push(init && init.signal);
      const file = path.join(assets, url.split('/').pop());
      if (mode === 'fail') throw new TypeError('Failed to fetch');
      if (mode === 'stall') return { ok: true, status: 200, arrayBuffer: () => new Promise(() => {}) };
      return { ok: true, status: 200, arrayBuffer: async () => fs.readFileSync(file) };
    },
    createWorker: () => Promise.reject(new Error('unused')),
  });
  // a body that never ends: the check gives up at its deadline
  const stalled = ocr.status();
  await settle();
  assert.equal(signals.length, 3);
  assert.ok(signals.every((s) => s && !s.aborted));
  tick(20_000);
  const st1 = await stalled;
  assert.equal(st1.installed, false);
  assert.ok(signals.every((s) => s.aborted), 'the requests are aborted');
  // a request that fails: also not remembered
  mode = 'fail';
  assert.equal((await ocr.status()).installed, false);
  assert.equal(signals.length, 6);
  // the network is back: the next call checks again and succeeds
  mode = 'ok';
  const st3 = await ocr.status();
  assert.equal(st3.installed, true);
  assert.deepEqual(st3.langs, OCR_MODELS.map((f) => f.lang));
  assert.equal(timers.size, 0, 'no deadline timer is left');
});

test('disposing the web API during an OCR startup ends it and starts nothing more', async () => {
  const { createLocalApi } = await loadApiLocal();
  const { createWebOcr } = await import('../../../src/renderer/web-ocr.js');
  const { OCR_CLOSED_ERROR } = require('../../../src/shared/ocr-pool');
  const assets = path.join(__dirname, '..', '..', '..', 'assets', 'ocr');
  let starts = 0, kills = 0, release;
  const ocr = createWebOcr({
    base: new URL('https://app.test/'),
    max: 2,
    fetchImpl: async (url) => ({ ok: true, status: 200, arrayBuffer: async () => fs.readFileSync(path.join(assets, url.split('/').pop())) }),
    createWorker: () => {
      starts++;
      return { ready: new Promise((resolve) => { release = resolve; }), kill: () => { kills++; return undefined; } };
    },
  });
  const { api, dispose } = await createLocalApi({ platform: createMemoryPlatform(), blobUrlApi: makeFakeBlobApi(), ocr });
  const job = api.ocrRecognize(new Uint8Array(1), ['eng']);
  while (!starts) await new Promise((r) => setImmediate(r));
  dispose();
  await assert.rejects(job, { message: OCR_CLOSED_ERROR });
  release({ recognize: async () => ({ data: { blocks: [] } }), terminate: async () => {} });
  await assert.rejects(api.ocrRecognize(new Uint8Array(1), ['eng']), { message: OCR_CLOSED_ERROR });
  await new Promise((r) => setImmediate(r));
  assert.equal(starts, 1);
  assert.equal(kills, 1);
});

test('the web OCR pool reports damaged or missing model files instead of starting a reader', async () => {
  const { createWebOcr } = await import('../../../src/renderer/web-ocr.js');
  let started = 0;
  const ocr = createWebOcr({
    base: new URL('https://app.test/'),
    max: 1,
    fetchImpl: async (url) => ({ ok: !url.endsWith('rus.traineddata.gz'), arrayBuffer: async () => new Uint8Array(2952873) }),
    createWorker: () => { started++; return Promise.reject(new Error('unreachable')); },
  });
  const st = await ocr.status();
  assert.equal(st.installed, false);
  assert.deepEqual(st.langs, []);
  await assert.rejects(ocr.recognize(new Uint8Array(1), ['eng']), /reinstall StudyNotes/);
  assert.equal(started, 0);
});

test('files dropped or pasted into the page are imported as notebooks and page sources', async () => {
  const { createLocalApi } = await loadApiLocal();
  const platform = createMemoryPlatform();
  const { api, dispose } = await createLocalApi({ platform, blobUrlApi: makeFakeBlobApi() });
  try {
    const dropped = new File([Buffer.from('%PDF-1.4 dropped')], 'Handout.pdf', { type: 'application/pdf' });
    const [rel] = await api.importFiles('', [api.pathForFile(dropped)]);
    assert.equal(rel, 'Handout');
    assert.equal((await api.readNotebook(rel)).hasPdf, true);
    assert.equal((await platform.fs.stat(`${rel}/source.pdf`)).size, dropped.size);
    const src = await api.addSourceFile(rel, api.pathForFile(dropped));
    assert.equal(src.name, 'Handout.pdf');
    assert.match(src.file, /^sources\/[a-f0-9]+\.pdf$/);
    // like the desktop: other files are skipped
    const note = new File([Buffer.from('hello')], 'notes.txt', { type: 'text/plain' });
    assert.deepEqual(await api.importFiles('', [api.pathForFile(note)]), []);
    // a dropped file larger than the limit is refused before it is read into memory
    let read = false;
    const huge = { name: 'Huge.pdf', size: 1e12, arrayBuffer: async () => { read = true; return new ArrayBuffer(1); } };
    await assert.rejects(api.addSourceFile(rel, huge));
    assert.equal(read, false);
  } finally {
    dispose();
  }
});
