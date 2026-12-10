'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createSpeechAudio } = require('../../../src/main/speech-audio');

const frame = 512;
const make = (o = {}) => createSpeechAudio({ frameSamples: frame, filterSilence: true, nativeStreaming: false, longForm: false, maxAudioMs: 0, ...o });
const frames = (count) => Float32Array.from({ length: count * frame }, (_, i) => (Math.floor(i / frame) + 1) / 1000);
const seconds = (n) => Math.floor((n * 16000) / frame);
const flat = (chunks) => Float32Array.from(chunks.flatMap((c) => [...c]));

test('keeps audio before and after the speech (longer after for streaming), never twice', () => {
  for (const nativeStreaming of [false, true]) {
    const audio = make({ nativeStreaming });
    const pcm = frames(100);
    const chunks = [];
    for (let i = 0; i < 100; i++) {
      audio.append(pcm.subarray(i * frame, (i + 1) * frame));
      audio.score(i, [i >= 20 && i < 24 ? 0.9 : 0]);
      chunks.push(...audio.take());
    }
    chunks.push(...audio.take(true));
    assert.deepEqual(flat(chunks), pcm.subarray(6 * frame, (24 + (nativeStreaming ? 52 : 15)) * frame), `streaming ${nativeStreaming}`);
  }
});

test('a long recording is cut at its pauses into stretches the model can hear, in order', () => {
  const audio = make({ filterSilence: false });
  const pcm = frames(seconds(100));
  const chunks = [];
  for (let start = 0; start < pcm.length; start += frame * 7) {
    const piece = pcm.subarray(start, start + frame * 7);
    audio.append(piece);
    audio.score(start / frame, Array.from({ length: piece.length / frame }, (_, i) => {
      const t = ((start / frame + i) * frame) / 16000;
      return (t >= 28 && t < 29) || (t >= 55 && t < 56) ? 0 : 1;
    }));
    chunks.push(...audio.take());
  }
  assert.ok(chunks.length > 0, 'chunks while recording');
  assert.ok(Math.abs(chunks[0].length / 16000 - 28.5) < 0.1, String(chunks[0].length / 16000));
  chunks.push(...audio.take(true));
  assert.deepEqual(flat(chunks), pcm);
  assert.ok(chunks.every((c) => c.length <= 40 * 16000));
  assert.ok(chunks.at(-1).length >= 5 * 16000);
});

test('a model that takes long audio gets it in one piece at the end', () => {
  const audio = make({ filterSilence: false, longForm: true });
  const pcm = frames(seconds(90));
  audio.append(pcm);
  audio.score(0, new Array(pcm.length / frame).fill(1));
  assert.equal(audio.take().length, 0);
  const end = audio.take(true);
  assert.equal(end.length, 1);
  assert.equal(end[0].length, pcm.length);
});

test('a short sound stopped before its onset is confirmed is still kept', () => {
  const audio = make();
  const pcm = frames(20);
  audio.append(pcm);
  audio.score(0, [...new Array(19).fill(0), 0.9]);
  assert.ok(flat(audio.take(true)).length > 0);
});

test('scores out of order or out of range are refused', () => {
  const audio = make();
  audio.append(frames(2));
  assert.throws(() => audio.score(1, [0.5]));
  assert.throws(() => audio.score(0, [1.5]));
});

const { splitAudio } = require('../../../src/main/speech-audio');
test('a long audio file is cut into pieces at its quietest moments, covering every sample', () => {
  const sr = 16000;
  // 95 s of "speech" with a short pause at 28.5 s and 57 s
  const pcm = Float32Array.from({ length: 95 * sr }, (_, i) => {
    const t = i / sr;
    return (Math.abs(t - 28.5) < 0.15 || Math.abs(t - 57) < 0.15) ? 0 : 0.3 * Math.sin(i / 5);
  });
  const pieces = splitAudio(pcm, { pieceSeconds: 30, searchSeconds: 5 });
  assert.strictEqual(pieces[0][0], 0);
  assert.strictEqual(pieces.at(-1)[1], pcm.length);
  for (let i = 1; i < pieces.length; i++) assert.strictEqual(pieces[i][0], pieces[i - 1][1]);
  assert.ok(pieces.every(([a, b]) => b - a <= 30 * sr), JSON.stringify(pieces));
  assert.ok(Math.abs(pieces[0][1] / sr - 28.5) < 0.2, String(pieces[0][1] / sr));
  assert.ok(Math.abs(pieces[1][1] / sr - 57) < 0.2, String(pieces[1][1] / sr));
  assert.deepStrictEqual(splitAudio(new Float32Array(sr * 10)), [[0, sr * 10]]);
});
