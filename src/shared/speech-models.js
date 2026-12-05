'use strict';
// Catalog of local Whisper ONNX models (onnx-community) and pure helpers
// shared by the main process and the renderer.

const DEFAULT_MODEL = 'base';

const MODELS = {
  base: {
    id: 'onnx-community/whisper-base',
    dtype: 'q8',
    sizeMB: 80,
    multilingual: true,
    name: 'Base',
    label: 'Base (about 80 MB, fast, multilingual)',
  },
  small: {
    id: 'onnx-community/whisper-small',
    dtype: 'q8',
    sizeMB: 250,
    multilingual: true,
    name: 'Small',
    label: 'Small (about 250 MB, balanced, multilingual)',
  },
  medium: {
    id: 'onnx-community/whisper-medium-ONNX',
    dtype: 'q8',
    sizeMB: 990,
    multilingual: true,
    name: 'Medium',
    label: 'Medium (about 990 MB, accurate, slower, multilingual)',
  },
  'large-v3-turbo': {
    id: 'onnx-community/whisper-large-v3-turbo',
    dtype: 'q8',
    sizeMB: 1100,
    multilingual: true,
    name: 'Large v3 Turbo',
    label: 'Large v3 Turbo (about 1.1 GB, strongest, slower, multilingual)',
  },
  'distil-small-en': {
    id: 'onnx-community/distil-small.en',
    dtype: 'q8',
    sizeMB: 175,
    multilingual: false,
    name: 'Distil Small',
    label: 'Distil Small (about 175 MB, fast, English only)',
  },
};

const LANGUAGES = ['german', 'english', 'russian', 'french', 'spanish', 'italian', 'ukrainian', 'polish', 'turkish'];

const DTYPE_SUFFIX = {
  fp32: '',
  fp16: '_fp16',
  int8: '_int8',
  uint8: '_uint8',
  q8: '_quantized',
  q4: '_q4',
  q4f16: '_q4f16',
  bnb4: '_bnb4',
};

function dtypeSuffix(dtype = 'q8') {
  return Object.prototype.hasOwnProperty.call(DTYPE_SUFFIX, dtype) ? DTYPE_SUFFIX[dtype] : '_quantized';
}

function requiredOnnxFiles(key) {
  const m = MODELS[key];
  if (!m) throw new Error('Unknown model');
  const suf = dtypeSuffix(m.dtype);
  return [`encoder_model${suf}.onnx`, `decoder_model_merged${suf}.onnx`];
}

function resolveLanguage(key, language) {
  const m = MODELS[key];
  if (!m) throw new Error('Unknown model');
  if (!m.multilingual) return 'english';
  return LANGUAGES.includes(language) ? language : 'german';
}

function transcribeOptions(key, language) {
  const m = MODELS[key];
  if (!m) throw new Error('Unknown model');
  if (!m.multilingual) return { chunk_length_s: 30, stride_length_s: 5 };
  return { language: resolveLanguage(key, language), task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 };
}

function formatModelSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n === 0) return '0 MB';
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

function formatApproxSize(sizeMB) {
  const n = Math.max(0, Number(sizeMB) || 0);
  if (n >= 1000) return `${(n / 1000).toFixed(1)} GB`;
  return `${Math.round(n)} MB`;
}

function speechInfoPayload() {
  return {
    models: Object.fromEntries(Object.entries(MODELS).map(([k, m]) => [k, m.label])),
    details: Object.fromEntries(Object.entries(MODELS).map(([k, m]) => [k, { name: m.name, label: m.label, sizeMB: m.sizeMB, multilingual: m.multilingual }])),
    languages: LANGUAGES,
  };
}

module.exports = {
  DEFAULT_MODEL,
  MODELS,
  LANGUAGES,
  dtypeSuffix,
  requiredOnnxFiles,
  resolveLanguage,
  transcribeOptions,
  formatModelSize,
  formatApproxSize,
  speechInfoPayload,
};
