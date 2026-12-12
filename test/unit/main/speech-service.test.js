'use strict';
// The main process's speech recordings: one dictation at a time with a session
// id (a second window takes over, the first keeps its text), and audio files of
// the chat in pieces, so a dictation never waits behind a long file.
const test = require('node:test');
const assert = require('node:assert');
const { SpeechService } = require('../../../src/main/speech-service');

const tone = (sec) => Float32Array.from({ length: Math.round(sec * 16000) }, (_, i) => 0.2 * Math.sin(i / 5));

// a client that records what it is asked, in order; transcribe takes `pieceMs`
function fakeClient({ pieceMs = 0 } = {}) {
  const log = [];
  let heard = 0;
  return {
    log,
    streaming: false,
    async begin() { log.push('begin'); this.streaming = true; heard = 0; return { streaming: false, backend: 'CPU' }; },
    async feed(pcm) { log.push('feed'); heard += pcm.length; return { revision: 1, preview: null }; },
    async finish() { log.push('finish'); this.streaming = false; return `text of ${(heard / 16000).toFixed(1)} s`; },
    async cancel() { log.push('cancel'); this.streaming = false; },
    async transcribe(pcm) { log.push('piece'); await new Promise((r) => setTimeout(r, pieceMs)); return `piece ${(pcm.length / 16000).toFixed(0)} s`; },
  };
}
const request = async () => ({ language: 'auto' });

test('a dictation has a session id; feed, finish and cancel need it', async () => {
  const client = fakeClient();
  const s = new SpeechService({ client, request });
  const { session } = await s.begin({});
  assert.ok(session);
  await s.feed(session, tone(1));
  assert.deepStrictEqual(await s.finish(session), { text: 'text of 1.0 s' });
  await assert.rejects(s.feed(session, tone(1)), /no dictation/i);
});

test('a second window takes over: the first gets a clear message and keeps what it said', async () => {
  const client = fakeClient();
  const s = new SpeechService({ client, request });
  const a = (await s.begin({})).session;
  await s.feed(a, tone(2));
  const b = (await s.begin({})).session;
  assert.notStrictEqual(a, b);
  const stale = await s.feed(a, tone(1));
  assert.ok(stale.ended && /another window/i.test(stale.message), JSON.stringify(stale));
  await s.feed(b, tone(1));
  assert.deepStrictEqual(await s.finish(a), { text: 'text of 2.0 s', ended: true });
  assert.deepStrictEqual(await s.finish(b), { text: 'text of 1.0 s' });
  // a stale cancel does not end the window that took over
  const c = (await s.begin({})).session;
  await s.cancel(a);
  await s.feed(c, tone(1));
  assert.deepStrictEqual(await s.finish(c), { text: 'text of 1.0 s' });
});

test('an audio file goes in pieces; a dictation started meanwhile gets in between', async () => {
  const client = fakeClient({ pieceMs: 30 });
  const s = new SpeechService({ client, request });
  const progress = [];
  const file = s.transcribeFile(tone(100), {}, { job: 'j1', progress: (f) => progress.push(f) });
  await new Promise((r) => setTimeout(r, 10));
  const { session } = await s.begin({});
  await s.feed(session, tone(1));
  const said = await s.finish(session);
  const res = await file;
  assert.strictEqual(said.text, 'text of 1.0 s');
  assert.ok(client.log.indexOf('finish') < client.log.lastIndexOf('piece'), client.log.join(','));
  assert.match(res.text, /^piece \d+ s( piece \d+ s)+$/);
  assert.ok(progress.length >= 4 && progress.at(-1) === 1, JSON.stringify(progress));
});

test('removing the file in the chat cancels its transcription', async () => {
  const client = fakeClient({ pieceMs: 30 });
  const s = new SpeechService({ client, request });
  const file = s.transcribeFile(tone(150), {}, { job: 'j2' });
  await new Promise((r) => setTimeout(r, 40));
  s.cancelFile('j2');
  assert.deepStrictEqual(await file, { cancelled: true });
  assert.ok(client.log.filter((x) => x === 'piece').length <= 2, client.log.join(','));
});

test('takeover keeps text from the first window while finish is still pending', async () => {
  const client = fakeClient();
  const s = new SpeechService({ client, request });
  const a = (await s.begin()).session;
  const final = Promise.withResolvers();
  client.finish = () => final.promise;
  const b = s.begin();
  assert.ok((await s.feed(a, tone(0.1))).ended);
  const text = s.finish(a);
  final.resolve('first words');
  assert.deepStrictEqual(await text, { text: 'first words', ended: true });
  assert.ok(s.current((await b).session));
  assert.strictEqual(s.ended.size, 0);
});

test('removing a file during decoding skips the model request', async () => {
  const client = fakeClient();
  const s = new SpeechService({ client, request: assert.fail });
  s.cancelFile('decoding');
  assert.deepStrictEqual(await s.transcribeFile(tone(1), {}, { job: 'decoding' }), { cancelled: true });
  assert.deepStrictEqual(client.log, []);
});

test('a window that closes ends its dictation; another window\'s dictation goes on', async () => {
  const client = fakeClient();
  const s = new SpeechService({ client, request });
  const a = (await s.begin({}, 'window A')).session;
  await s.leave('window B');
  assert.strictEqual(client.streaming, true);
  await s.leave('window A');
  assert.strictEqual(client.streaming, false, 'the engine is free for audio files again');
  await assert.rejects(s.feed(a, tone(1)), /no dictation/i);
  const b = (await s.begin({}, 'window B')).session;
  await s.leave('window A');
  await s.feed(b, tone(1));
  assert.deepStrictEqual(await s.finish(b), { text: 'text of 1.0 s' });
});

test('a window that closes while its dictation is still starting leaves nothing running', async () => {
  const client = fakeClient();
  let go;
  const s = new SpeechService({ client, request: () => new Promise((r) => { go = () => r({ language: 'auto' }); }) });
  const begun = s.begin({}, 'window A');
  await new Promise(setImmediate);
  await s.leave('window A');
  go();
  await assert.rejects(begun, /no dictation/i);
  assert.ok(!client.log.includes('begin'));
});
