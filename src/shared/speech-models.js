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

const LANGUAGE_NAMES = { german: 'German', english: 'English', russian: 'Russian', french: 'French', spanish: 'Spanish', italian: 'Italian', ukrainian: 'Ukrainian', polish: 'Polish', turkish: 'Turkish' };
// the codes in Whisper's <|xx|> language tokens
const WHISPER_CODES = { german: 'de', english: 'en', russian: 'ru', french: 'fr', spanish: 'es', italian: 'it', ukrainian: 'uk', polish: 'pl', turkish: 'tr' };
// the user's languages unless settings.speech.languages lists others (the same
// three the app reads in scans and spells)
const DEFAULT_LANGUAGES = ['russian', 'german', 'english'];
// how much (in logits) the language of the phrase before counts
const STICKY = 1;
const STICKY_SHORT = 2.5; // under 3 s the detection is unsure

function userLanguages(settings) {
  const list = (settings.speech?.languages || []).filter((l) => LANGUAGES.includes(l));
  return list.length ? list : DEFAULT_LANGUAGES;
}

/**
 * 'auto' or the language picked by hand (speech.fixedLanguage). The older
 * speech.language counts unless it is what older versions stored on their own
 * for this app language.
 */
function languageChoice(settings) {
  const { fixedLanguage, language } = settings.speech || {};
  if (fixedLanguage === 'auto' || LANGUAGES.includes(fixedLanguage)) return fixedLanguage;
  const silentDefault = { de: 'german', ru: 'russian' }[settings.lang] || 'english';
  return LANGUAGES.includes(language) && language !== silentDefault ? language : 'auto';
}

/** The languages a recording may be in; more than one means detect. */
function dictationLanguages(settings) {
  const choice = languageChoice(settings);
  return choice === 'auto' ? userLanguages(settings) : [choice];
}

/** scores: { language: logit } of Whisper's language tokens → the language among `allowed`. */
function pickLanguage(scores, allowed, previous, seconds = Infinity) {
  let best = allowed.includes(previous) ? previous : allowed[0];
  let top = -Infinity;
  for (const l of allowed) {
    const score = (scores[l] ?? -Infinity) + (l === previous ? (seconds < 3 ? STICKY_SHORT : STICKY) : 0);
    if (score > top) { best = l; top = score; }
  }
  return best;
}

/**
 * Words from the notebook as one line for Whisper's prompt, most important
 * first: each once, with letters, at most 40 of them and 200 characters.
 */
function termPrompt(terms) {
  const seen = new Set();
  let line = '';
  for (const term of Array.isArray(terms) ? terms : []) {
    const word = typeof term === 'string' ? term.trim() : '';
    if (!/\p{L}/u.test(word) || /<\||[\n\r]/.test(word) || seen.has(word.toLowerCase())) continue;
    const next = line ? `${line}, ${word}` : word;
    if (next.length > 200) continue;
    seen.add(word.toLowerCase());
    line = next;
    if (seen.size === 40) break;
  }
  return line;
}

// What Whisper writes into silence or noise: subtitle credits and sign-offs.
// Each pattern has to cover a whole sentence.
const HALLUCINATIONS = [
  /^untertitel(ung)?$/i,
  /^untertitel(ung)?( \p{L}+){0,3} amara\.org[- ]community$/iu,
  /^untertitel(ung)?( im auftrag)? des (zdf|wdr|swr|ndr|mdr|br|orf)\b.{0,30}$/i,
  /^[Uu]ntertitel(ung)?( von)? \p{Lu}\p{L}+ \p{Lu}\p{L}+(, \d{4})?$/u,
  /^[Ss]ubtitles( by( the)? [Aa]mara\.org [Cc]ommunity| by \p{Lu}\S+( \p{Lu}\S+)?)?$/u,
  /^(thanks|thank you)( (so|very) much)? for watching$/i,
  /^субтитры( (сделал|создавал|делал|подготовил|подогнал|добавил)[аи]?:? \S+( \S+)?)?$/i,
  /^субтитры( \p{L}+){0,2} amara\.org$/iu,
  /^редактор субтитров .{1,30}( корректор .{1,30})?$/i,
  /^продолжение следует$/i,
];

/** Is this "recognised" text (almost) entirely nothing? Real sentences that mention subtitles are not. */
function isNoise(text) {
  const trim = (s) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const whole = String(text || '').trim();
  // nothing but tags like "(Musik) [Applause]", with at most punctuation between them
  if (/^(?:[^\p{L}\p{N}([]*(?:\([^()]*\)|\[[^[\]]*\]))+[^\p{L}\p{N}([]*$/u.test(whole) || !trim(whole)) return true;
  const known = (s) => HALLUCINATIONS.some((re) => re.test(s));
  return known(trim(whole)) || whole.split(/(?<=[.!?…])\s+/).map(trim).filter(Boolean).every(known);
}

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
  LANGUAGE_NAMES,
  WHISPER_CODES,
  languageChoice,
  dictationLanguages,
  pickLanguage,
  termPrompt,
  isNoise,
  dtypeSuffix,
  requiredOnnxFiles,
  resolveLanguage,
  transcribeOptions,
  formatModelSize,
  formatApproxSize,
  speechInfoPayload,
};
