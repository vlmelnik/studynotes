'use strict';
// When dictation recognises the phrase still being spoken, and what it shows.
const test = require('node:test');
const assert = require('node:assert');
const { livePasses, joinSpoken, PASS_EVERY, MAX_PASS } = require('../../../src/shared/live-dictation');

const R = 16000;
const tick = () => new Promise((r) => setImmediate(r));

// a clock, a recogniser whose answers the test gives, and what is on screen
function setup() {
  const s = { time: 10_000, calls: [], shown: [] };
  s.live = livePasses({
    now: () => s.time,
    show: (text) => s.shown.push(text),
    recognise: (samples, language) => new Promise((resolve, reject) => s.calls.push({ samples, language, resolve, reject })),
  });
  // the cutter's view of the phrase being spoken
  s.part = (key, seconds, quiet = 0) => ({ key, length: Math.round(seconds * R), quiet: Math.round(quiet * R), samples: () => new Float32Array(Math.round(seconds * R)) });
  s.next = (key, seconds, quiet) => s.live.next(key === null ? null : s.part(key, seconds, quiet));
  s.answer = async (text, ms = 100, extra = {}) => {
    s.time += ms;
    s.calls.at(-1).resolve({ text, language: 'german', ...extra });
    await tick();
  };
  return s;
}

test('live: the first pass waits for enough speech, then its words are shown', async () => {
  const s = setup();
  s.next('a', 0.5);
  assert.strictEqual(s.calls.length, 0, 'too little audio');
  s.next('a', 1.0);
  assert.strictEqual(s.calls.length, 1);
  assert.strictEqual(s.calls[0].samples.length, R);
  await s.answer(' Hello there ');
  assert.deepStrictEqual(s.shown, ['Hello there']);
});

test('live: one pass at a time, and not more often than every ~0.8 s', async () => {
  const s = setup();
  s.next('a', 1.0);
  s.time += 900; // past the pace limit
  s.next('a', 3.0);
  assert.strictEqual(s.calls.length, 1, 'the first one still runs');
  await s.answer('one', 0);
  s.next('a', 3.2);
  assert.strictEqual(s.calls.length, 1, 'a rest of half the 900 ms pass');
  s.time += 450;
  s.next('a', 3.3);
  assert.strictEqual(s.calls.length, 2);
  await s.answer('two', 100);
  s.next('a', 3.6);
  assert.strictEqual(s.calls.length, 2, 'only 100 ms since the last start');
  s.time += PASS_EVERY;
  s.next('a', 4.2);
  assert.strictEqual(s.calls.length, 3);
});

test('live: no new speech (the pause that ends the phrase) means no new pass', async () => {
  const s = setup();
  s.next('a', 2.0);
  await s.answer('one');
  s.time += 1000;
  s.next('a', 3.0, 1.0); // only quiet since
  assert.strictEqual(s.calls.length, 1);
  s.next('a', 3.5, 0);
  assert.strictEqual(s.calls.length, 2);
});

test('live: slower than real time stops the passes for this phrase only', async () => {
  const s = setup();
  s.next('a', 2.0);
  await s.answer('one', 500);
  s.time += 500;
  s.next('a', 3.0); // 1 s of new audio
  await s.answer('one two', 1900); // … takes 1.9 s
  assert.deepStrictEqual(s.shown, ['one', 'one two'], 'its words are still the freshest');
  s.time += 5000;
  s.next('a', 9.0);
  assert.strictEqual(s.calls.length, 2, 'no more passes for this phrase');
  const settle = s.live.phraseEnd();
  settle();
  s.next('b', 1.5);
  assert.strictEqual(s.calls.length, 3, 'the next phrase tries again');
});

test('live: a pass over 2.5 s stops the passes for this phrase', async () => {
  const s = setup();
  s.next('a', 10);
  await s.answer('long', MAX_PASS + 1);
  s.time += 5000;
  s.next('a', 20);
  assert.strictEqual(s.calls.length, 1);
});

test('live: the final pass goes first – no live pass while one waits, and a late live result is ignored', async () => {
  const s = setup();
  s.next('a', 1.5);
  await s.answer('provisional');
  s.time += 1000;
  s.next('a', 2.5);
  const settle = s.live.phraseEnd(); // the cutter emitted the phrase
  assert.deepStrictEqual(s.shown, ['provisional'], 'stays until the final words are there');
  await s.answer('too late', 100);
  assert.deepStrictEqual(s.shown, ['provisional']);
  s.time += 5000;
  s.next('b', 2.0);
  assert.strictEqual(s.calls.length, 2, 'the final pass is still running');
  settle();
  assert.deepStrictEqual(s.shown, ['provisional', ''], 'replaced by the final words (or by nothing)');
  settle(); // twice does no harm
  s.next('b', 2.2);
  assert.strictEqual(s.calls.length, 3);
});

test('live: with two phrases waiting, passes start again only after both are final', async () => {
  const s = setup();
  const one = s.live.phraseEnd();
  const two = s.live.phraseEnd();
  one();
  one();
  s.next('c', 2.0);
  assert.strictEqual(s.calls.length, 0);
  two();
  s.next('c', 2.0);
  assert.strictEqual(s.calls.length, 1);
});

test('live: a sound the cutter drops (too short for a phrase) takes its words with it', async () => {
  const s = setup();
  s.next('a', 1.5);
  await s.answer('cough');
  s.next(null);
  assert.deepStrictEqual(s.shown, ['cough', '']);
});

test('live: words that are noise are not shown', async () => {
  const s = setup();
  s.next('a', 1.5);
  await s.answer('(Musik)');
  assert.deepStrictEqual(s.shown, []);
  s.time += 1000;
  s.next('a', 2.5);
  await s.answer('Real words');
  s.time += 1000;
  s.next('a', 3.5);
  await s.answer('...');
  assert.deepStrictEqual(s.shown, ['Real words', '']);
});

test('live: cancel removes the provisional words and ignores what still comes', async () => {
  const s = setup();
  s.next('a', 1.5);
  await s.answer('half a sen');
  s.time += 1000;
  s.next('a', 2.5);
  s.live.cancel();
  await s.answer('half a sentence');
  s.time += 5000;
  s.next('b', 3.0);
  assert.deepStrictEqual(s.shown, ['half a sen', '']);
  assert.strictEqual(s.calls.length, 2);
});

test('live: the language is reused once enough of the phrase was heard', async () => {
  const s = setup();
  s.next('a', 1.5);
  await s.answer('ja', 100);
  s.time += 1000;
  s.next('a', 3.5);
  assert.strictEqual(s.calls[1].language, null, '1.5 s are too little to be sure');
  await s.answer('ja genau', 100);
  s.time += 1000;
  s.next('a', 4.5);
  assert.strictEqual(s.calls[2].language, 'german');
  await s.answer('ja genau so', 100);
  s.live.phraseEnd()();
  s.time += 1000;
  s.next('b', 1.5);
  assert.strictEqual(s.calls[3].language, null, 'a new phrase may be in another language');
});

test('live: a failed or dropped pass shows nothing and does not stop dictation', async () => {
  const s = setup();
  s.next('a', 1.5);
  s.calls[0].reject(new Error('boom'));
  await tick();
  s.time += 1000;
  s.next('a', 2.5);
  assert.strictEqual(s.calls.length, 1, 'no retry loop inside the phrase');
  s.live.phraseEnd()();
  s.next('b', 1.5);
  await s.answer('', 3000, { stale: true }); // dropped for a final pass: not a measure of the machine
  assert.deepStrictEqual(s.shown, []);
  s.next('b', 2.5);
  assert.strictEqual(s.calls.length, 3);
});

test('dictated words are joined to the text before with one space', () => {
  assert.strictEqual(joinSpoken('', 'Hello'), 'Hello');
  assert.strictEqual(joinSpoken('Hello.', 'World'), ' World');
  assert.strictEqual(joinSpoken('Hello ', 'World'), 'World');
  assert.strictEqual(joinSpoken('Hello\n', 'World'), 'World');
});

// Whisper costs about the same for 1 s as for 10 s: the first pass of a phrase
// has no pass before it to compare with, only the 2.5 s limit
test('live: a first pass that takes longer than its audio does not stop the passes', async () => {
  const s = setup();
  s.next('a', 1.0);
  await s.answer('one', 1500);
  s.time += 750; // its rest
  s.next('a', 3.25); // 2.25 s were gained since it started
  assert.strictEqual(s.calls.length, 2);
  await s.answer('one two', 1600);
  s.time += 800;
  s.next('a', 5.65);
  assert.strictEqual(s.calls.length, 3, 'a steady pace keeps up');
});

test('live: after each pass Whisper rests half as long (busy at most 2/3 of the time on a slow machine)', async () => {
  const s = setup();
  s.next('a', 1.0);
  await s.answer('one', 2000); // a first pass is only limited by MAX_PASS
  s.next('a', 3.5);
  assert.strictEqual(s.calls.length, 1, 'resting');
  s.time += 999;
  s.next('a', 3.6);
  assert.strictEqual(s.calls.length, 1, 'still resting');
  s.time += 1;
  s.next('a', 3.7);
  assert.strictEqual(s.calls.length, 2);
});
