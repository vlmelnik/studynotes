'use strict';
// Study session: what is copied keeps being collected, even after one clipboard
// read hangs (a browser's picture that never loads) or comes back empty (locked).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter, once } = require('node:events');
const electronPath = require.resolve('electron');
require('electron');
const display = { bounds: { x: -1200, y: 80, width: 1200, height: 900 } };
class FakeWindow extends EventEmitter {
  constructor(options) {
    super();
    const { x, y, width, height } = options;
    this.bounds = { x, y, width, height };
    this.webContents = new EventEmitter();
    this.messages = [];
    this.webContents.send = (...args) => { this.messages.push(args); };
  }
  getBounds() { return this.bounds; }
  setAlwaysOnTop() {}
  setIgnoreMouseEvents() {}
  setContentProtection() {}
  loadURL(url) { this.url = url; return Promise.resolve(); }
  isDestroyed() { return false; }
  showInactive() { this.visible = true; }
  hide() { this.visible = false; }
}
const electron = require.cache[electronPath].exports = {
  BrowserWindow: FakeWindow,
  nativeImage: {},
  screen: { getPrimaryDisplay: () => display, getDisplayNearestPoint: () => display },
};
const { Study } = require('../../../src/main/study');
const { newSession } = require('../../../src/shared/capture-session');

const noImage = { isEmpty: () => true };

function session(clip, extra = {}) {
  const st = new Study({ main: () => null, dir: require('os').tmpdir(), test: true, clip, readTimeout: 200, ...extra });
  st.s = { ...newSession({ id: 's1', topic: '', prompt: '', startedAt: Date.now() }), rel: '' };
  st.paused = false;
  st.lastText = '';
  st.lastImage = '';
  return st;
}
const texts = (st) => st.s.items.filter((i) => i.kind === 'text').map((i) => i.text);

test('a clipboard read that hangs does not stop collecting', async () => {
  let text = 'first';
  let hang = true;
  const clip = {
    async readText() { return text; },
    readImage() { if (hang) { hang = false; return new Promise(() => {}); } return Promise.resolve(noImage); },
  };
  const st = session(clip);
  st.checkClipboard();
  await new Promise((r) => setTimeout(r, 400));
  text = 'second';
  await st.checkClipboard();
  assert.deepStrictEqual(texts(st), ['first', 'second']);
});

test('a clipboard signal whose read comes back empty is read again', async () => {
  let reads = 0;
  const clip = {
    async readText() { reads++; return reads === 1 ? '' : 'locked at first'; },
    async readImage() { return noImage; },
  };
  const st = session(clip, { retryDelay: 20 });
  st.gesture('clip');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepStrictEqual(texts(st), ['locked at first']);
});

test('a clipboard sequence with unchanged text retries a delayed image', async (t) => {
  let reads = 0;
  const image = { isEmpty: () => false, getSize: () => ({ width: 40, height: 30 }), toBitmap: () => Buffer.from('new image') };
  const st = session({
    async readText() { return 'existing text'; },
    async readImage() { return ++reads === 1 ? noImage : image; },
  }, { retryDelay: 10 });
  st.lastText = 'existing text';
  st.keepImage = async () => ({ hash: 'image', ...image.getSize() });
  const captured = new EventEmitter();
  st.push = () => captured.emit('item');
  const item = once(captured, 'item', { signal: AbortSignal.timeout(1000) });
  // Keep the timeout referenced so a broken retry fails this test.
  const timeout = setTimeout(() => {}, 1050);
  t.after(() => clearTimeout(timeout));
  st.gesture('clip 42');
  await item;
  assert.deepStrictEqual(st.s.items.map((entry) => entry.kind), ['region']);
});

test('a later clipboard read can recover when an HTML image URL temporarily fails', async () => {
  const image = { isEmpty: () => false, getSize: () => ({ width: 40, height: 30 }), toBitmap: () => Buffer.from('pixels') };
  Object.assign(electron.nativeImage, { createEmpty: () => noImage, createFromBuffer: () => image });
  let fetches = 0;
  electron.net = { fetch: async () => ++fetches === 1 ? { ok: false } : { ok: true, arrayBuffer: async () => Buffer.from('pixels') } };
  electron.clipboard = {
    readText: async () => '',
    read: async () => [{
      types: ['text/html'],
      getType: async () => new Blob(['<img src="https://example.com/temporary.png">']),
    }],
  };
  const st = session();
  st.keepImage = async () => ({ hash: 'image', ...image.getSize() });
  await st.checkClipboard();
  await st.checkClipboard();
  assert.deepStrictEqual(st.s.items.map((entry) => entry.kind), ['region']);
});

for (const fixture of [
  { name: 'CF_DIB exposed by Electron as PNG', formats: { 'image/png': 'pixels' } },
  { name: 'HTML-only image with a single-quoted source', formats: { 'text/html': "<img src='data:image/png;base64,cGl4ZWxz'>" } },
  { name: 'HTML fallback after delayed PNG fails', formats: { 'image/png': null, 'text/html': '<img src="data:image/png;base64,cGl4ZWxz">' } },
  { name: 'native PNG takes priority over an HTML URL', formats: { 'text/html': '<img src="https://example.com/image.png">', 'image/png': 'pixels' } },
]) {
  test('image-only clipboard: ' + fixture.name, async (t) => {
    const image = { isEmpty: () => false, getSize: () => ({ width: 40, height: 30 }), toBitmap: () => Buffer.from('pixels') };
    let fetched = false;
    Object.assign(electron.nativeImage, {
      createEmpty: () => noImage,
      createFromBuffer: (bytes) => bytes.toString() === 'pixels' ? image : noImage,
      createFromDataURL: (src) => src === 'data:image/png;base64,cGl4ZWxz' ? image : noImage,
    });
    electron.net = { fetch: async () => { fetched = true; throw new Error('unexpected network request'); } };
    electron.clipboard = {
      readText: async () => '',
      read: async () => [{
        types: Object.keys(fixture.formats),
        async getType(type) {
          if (fixture.formats[type] === null) throw new Error('delayed rendering failed');
          return new Blob([fixture.formats[type]]);
        },
      }],
    };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-clip-test-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const st = session(undefined, { dir });
    st.folder = dir;
    st.keepImage = async () => ({ hash: 'image', ...image.getSize() });
    await st.checkClipboard();
    assert.deepStrictEqual(st.s.items.map((entry) => entry.kind), ['region']);
    assert.strictEqual(fetched, false);
  });
}

test('a drag before the live overlay loads draws the latest rectangle on the selected display', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sn-veil-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const hook = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), say() {} });
  let sendLine;
  const st = session({ async readText() { return ''; }, async readImage() { return noImage; } }, {
    dir, test: false, startHook(onLine) { sendLine = onLine; return hook; },
  });
  t.after(() => st.quiet());
  await st.resume();
  sendLine('snip-start -1100 140');
  sendLine('snip-move -905 260');
  const veil = st.veilWin;
  assert.deepStrictEqual(veil.bounds, display.bounds);
  assert.strictEqual(!!veil.visible, false, 'wait for the renderer to listen');
  assert.deepStrictEqual(veil.messages, []);
  veil.webContents.emit('did-finish-load');
  assert.strictEqual(veil.visible, true);
  assert.deepStrictEqual(veil.messages.at(-1), ['snip:rect', { x: 100, y: 60, width: 195, height: 120 }]);
  st.endLive();
  assert.strictEqual(veil.visible, false);
});

test('a right click on a picture collects the picture (the hook sends its rectangle)', async () => {
  const st = session({ async readText() { return ''; }, async readImage() { return noImage; } });
  const got = [];
  st.screenShot = async () => ({ img: 'shot', d: { bounds: { x: 0, y: 0, width: 1000, height: 800 } } });
  st.addRegion = async (img, d, rect, kind) => { got.push({ rect, kind }); };
  await st.gesture('image 100 50 300 200');
  assert.deepStrictEqual(got, [{ rect: { x: 100, y: 50, width: 300, height: 200 }, kind: 'region' }]);
});

// the hook exists on Windows only (elsewhere the clipboard is always polled)
test('the gesture hook ending mid-session: the clipboard is watched instead', { skip: process.platform !== 'win32' && 'needs Windows' }, async () => {
  let text = 'before';
  const st = session({ async readText() { return text; }, async readImage() { return noImage; } }, { test: false });
  const ps = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), say() {}, exitCode: null });
  st.o.startHook = () => ps;
  st.veil = () => {};
  try {
  await st.resume();
  assert.strictEqual(st.watch, null, 'with a hook nothing is polled');
  ps.exitCode = 1; ps.emit('exit', 1, null);
  assert.ok(st.watch, 'the hook is gone: polling');
  text = 'after the hook ended';
  await st.checkClipboard();
  assert.deepStrictEqual(texts(st), ['after the hook ended']);
  } finally { st.quiet(); } // timers off, or the test run never ends
});
