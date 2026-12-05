'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('speech: checks the audio, the length and the language before anything runs', async () => {
  process.env.STUDYNOTES_SPEECH_FAKE = '1';
  const { Speech, MODELS, LANGUAGES } = require('../../../src/main/speech');
  const s = new Speech(path.join(os.tmpdir(), 'sn-speech-test'));
  assert.deepStrictEqual(Object.keys(MODELS), ['base', 'small', 'medium', 'large-v3-turbo', 'distil-small-en']);
  assert.ok(LANGUAGES.includes('german') && LANGUAGES.includes('russian'));
  await assert.rejects(() => s.transcribe(new Float32Array(0)), /No audio/);
  await assert.rejects(() => s.transcribe([1, 2, 3]), /No audio/);
  await assert.rejects(() => s.transcribe(new Float32Array(16000 * 60 * 60 * 2 + 16000)), /longer than 2 hours/);
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 3), { language: 'klingon' }), 'fake transcript: 3.0 s, german, base');
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 2), { model: 'large-v3-turbo', language: 'russian' }), 'fake transcript: 2.0 s, russian, large-v3-turbo');
  assert.strictEqual(await s.transcribe(new Float32Array(16000 * 2), { model: 'distil-small-en', language: 'russian' }), 'fake transcript: 2.0 s, english, distil-small-en');
  await assert.rejects(() => s.transcribe(new Float32Array(16000), { model: 'huge' }), /Unknown model/);
  await assert.rejects(() => s.status('huge'), /Unknown model/);
  await assert.rejects(() => s.remove('huge'), /Unknown model/);
  await assert.rejects(() => s.download('huge', () => {}), /Unknown model/);
  delete process.env.STUDYNOTES_SPEECH_FAKE;
});

test('speech: status checks both ONNX files and remove deletes model files from disk', async () => {
  delete process.env.STUDYNOTES_SPEECH_FAKE;
  const { Speech } = require('../../../src/main/speech');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-speech-fs-'));
  try {
    const s = new Speech(dir);
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 0 });

    // Partial download (only decoder present) is not marked downloaded, but reports size
    const onnxDir = path.join(s.modelDir('large-v3-turbo'), 'onnx');
    fs.mkdirSync(onnxDir, { recursive: true });
    fs.writeFileSync(path.join(onnxDir, 'decoder_model_merged_quantized.onnx'), Buffer.alloc(128));
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 128 });

    // Complete download (encoder + decoder)
    fs.writeFileSync(path.join(onnxDir, 'encoder_model_quantized.onnx'), Buffer.alloc(256));
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: true, size: 384 });

    // Removing deletes the directory and frees space
    await s.remove('large-v3-turbo');
    assert.deepStrictEqual(await s.status('large-v3-turbo'), { downloaded: false, size: 0 });
    assert.strictEqual(fs.existsSync(s.modelDir('large-v3-turbo')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
