'use strict';
// Study session: what is copied keeps being collected, even after one clipboard
// read hangs (a browser's picture that never loads) or comes back empty (locked).
const test = require('node:test');
const assert = require('node:assert');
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
  const { EventEmitter } = require('events');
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
