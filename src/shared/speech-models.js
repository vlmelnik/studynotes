'use strict';
// Speech to text: the settings, how models are picked and listed, and the
// clean-up of the text. Pure, shared by the main process and the renderer.
// The model list itself (src/main/speech-catalog.json) stays in the main
// process. The recommendation, sorting, language and filler-word rules are
// ported from T3 Code (MIT, Copyright (c) 2026 T3 Tools Inc.; see
// THIRD-PARTY notices).

// Handy's reference benchmarks: when a model counts as fast enough, accurate
// enough and worth recommending (T3 Code's speechRecommendationPolicy.json)
const POLICY = {
  freeWaitSeconds: 3,
  waitWeight: 0.5,
  overallMaxWaitSeconds: 5,
  maxLanguageErrorPercent: 20,
  accurateMaxWaitSeconds: 10,
  fastMaxWaitSeconds: 4,
};

// the user's languages unless settings.speech.languages lists others (the same
// three the app reads in scans and spells)
const DEFAULT_LANGUAGES = ['ru', 'de', 'en'];
// what older versions stored (Whisper language names)
const OLD_NAMES = { german: 'de', english: 'en', russian: 'ru', french: 'fr', spanish: 'es', italian: 'it', ukrainian: 'uk', polish: 'pl', turkish: 'tr' };

const DEVICES = ['auto', 'cpu', 'gpu'];
const UNLOAD = { immediately: 0, min_2: 2 * 60000, min_5: 5 * 60000, min_10: 10 * 60000, min_15: 15 * 60000, hour_1: 60 * 60000, never: Infinity };
const SETTINGS_VERSION = 2;
const MAX_RECORDING_SECONDS = 5 * 60;

/**
 * settings.speech with every field set. Settings of older versions (Whisper
 * models, a fixed language they chose on their own) become the new defaults:
 * no model chosen yet (the app picks one) and the language back on Auto.
 */
function speechSettings(settings) {
  const old = (settings && settings.speech) || {};
  const migrate = old.version !== SETTINGS_VERSION;
  const sp = {
    enabled: !!old.enabled,
    modelId: migrate ? null : (typeof old.modelId === 'string' ? old.modelId : null),
    language: migrate || typeof old.language !== 'string' ? 'auto' : old.language,
    languages: userLanguages(old.languages),
    device: DEVICES.includes(old.device) ? old.device : 'auto',
    unload: Object.prototype.hasOwnProperty.call(UNLOAD, old.unload) ? old.unload : 'min_15',
    streaming: migrate ? old.live !== false : old.streaming !== false,
    filterSilence: old.filterSilence !== false,
    removeFillers: old.removeFillers !== false,
    version: SETTINGS_VERSION,
  };
  return sp;
}

function userLanguages(list) {
  const codes = (Array.isArray(list) ? list : []).map((l) => OLD_NAMES[l] || l).filter((l) => typeof l === 'string' && /^[a-z]{2,3}$/.test(l));
  return codes.length ? [...new Set(codes)] : DEFAULT_LANGUAGES.slice();
}

/** Reference accuracy/speed picks (Map id → 'recommended' | 'faster' | 'accurate'); no languages or tier: none. */
function recommendSpeechModels(models, languages, tier) {
  const wanted = [...new Set(languages || [])];
  const roles = new Map();
  if (!wanted.length || !tier) return roles;
  const scored = [];
  for (const model of models) {
    if (!wanted.every((l) => model.languages.includes(l))) continue;
    const errors = wanted.map((l) => model.benchmark?.accuracy?.[l]?.errorPercent);
    const wait = model.benchmark?.secondsPer30s?.[tier];
    if (wait == null || !Number.isFinite(wait) || wait < 0 || errors.some((e) => e === undefined || !Number.isFinite(e) || e < 0)) continue;
    const error = Math.exp(errors.reduce((sum, v) => sum + Math.log(v), 0) / errors.length);
    scored.push({ id: model.id, error, worst: Math.max(...errors), wait, cost: error + POLICY.waitWeight * Math.max(0, wait - POLICY.freeWaitSeconds) });
  }
  if (!scored.length) return roles;
  const useful = scored.filter((m) => m.worst < POLICY.maxLanguageErrorPercent);
  const pool = useful.length ? useful : scored;
  const lowest = (items, score) => items.reduce((best, it) => (best === undefined || score(it) < score(best) ? it : best), undefined);
  const withinBudget = pool.filter((m) => m.wait <= POLICY.overallMaxWaitSeconds);
  const best = useful.length
    ? lowest(withinBudget.length ? withinBudget : pool, (m) => m.cost)
    : lowest(pool, (m) => m.worst + m.error / 1000);
  const quicker = pool.filter((m) => m.wait < best.wait);
  const fast = useful.length
    ? (lowest(quicker.filter((m) => m.wait <= POLICY.fastMaxWaitSeconds), (m) => m.error) ?? lowest(quicker, (m) => m.wait + m.error / 1000))
    : undefined;
  const accurate = useful.length
    ? lowest(pool.filter((m) => m.error < best.error && m.wait <= POLICY.accurateMaxWaitSeconds), (m) => m.error)
    : undefined;
  for (const [m, role] of [[best, 'recommended'], [fast, 'faster'], [accurate, 'accurate']]) {
    if (m && !roles.has(m.id)) roles.set(m.id, role);
  }
  return roles;
}

const sortOrder = (m) => (m.active ? 0 : m.state === 'installed' ? 1 : m.state === 'downloading' || m.state === 'verifying' ? 2 : 3);

/**
 * The model list as Settings shows it. sort: 'recommended' | 'size' | 'accuracy' | 'speed';
 * languages: only models for all of them; downloadedOnly: installed ones.
 */
function filterSpeechModels(models, { search = '', languages = [], downloadedOnly = false, sort = 'recommended', accuracyLanguage, tier } = {}, recommendations = recommendSpeechModels(models, languages, tier)) {
  const query = search.trim().toLocaleLowerCase();
  const ranks = new Map([...recommendations.keys()].map((id, i) => [id, i]));
  const score = (m) => {
    if (sort === 'size') return m.size;
    if (sort === 'accuracy') return m.benchmark?.accuracy?.[accuracyLanguage]?.errorPercent ?? Infinity;
    if (sort === 'speed') return tier ? (m.benchmark?.secondsPer30s?.[tier] ?? Infinity) : Infinity;
    return sortOrder(m) * 4 + (ranks.get(m.id) ?? 3);
  };
  return models
    .filter((m) => languages.every((l) => m.languages.includes(l))
      && (!downloadedOnly || m.state === 'installed')
      && (!query || `${m.name} ${m.description}`.toLocaleLowerCase().includes(query)))
    .map((m, i) => [m, i])
    .sort(([a, i], [b, j]) => (score(a) - score(b)) || (sortOrder(a) - sortOrder(b)) || (i - j))
    .map(([m]) => m);
}

/**
 * The model to use when the user has not chosen one: a model already on this
 * computer (the best one for the user's languages first), else the
 * recommendation for those languages.
 */
function defaultSpeechModel(models, languages, tier) {
  const pick = (list) => {
    if (!list.length) return null;
    for (const langs of [languages, ...languages.map((l) => [l])]) {
      const roles = recommendSpeechModels(list, langs, tier);
      const id = roles.keys().next().value;
      if (id) return list.find((m) => m.id === id);
    }
    return list.find((m) => languages.some((l) => m.languages.includes(l))) || list[0];
  };
  return pick(models.filter((m) => m.state === 'installed')) || pick(models);
}

/** The language the model can produce from the requested one. */
function effectiveSpeechLanguage(model, intent) {
  if (model.languages.length === 1) return model.languages[0];
  if (intent !== 'auto' && model.languages.includes(intent)) return intent;
  if (model.supportsLanguageDetection) return 'auto';
  return model.languages.find((l) => l === 'en') ?? model.languages[0] ?? 'auto';
}

/**
 * transcribe.cpp accepts a language only when it equals an entry of the
 * model's own list byte for byte (Nemotron lists "de-DE" where the catalog says
 * "de"), so the request carries the loaded model's spelling. 'auto': no hint.
 */
function nativeSpeechLanguage(advertised, language) {
  if (!language || language === 'auto') return undefined;
  const tag = (v) => v.toLowerCase().replaceAll('_', '-');
  const wanted = tag(language);
  return advertised.find((e) => e === language)
    ?? advertised.find((e) => tag(e) === wanted)
    ?? (wanted.includes('-') ? undefined : advertised.find((e) => tag(e).split('-', 1)[0] === wanted))
    ?? language;
}

const UNIVERSAL_FILLERS = ['uh', 'uhm', 'umm', 'uhh', 'uhhh', 'ehh', 'ehm', 'ahm', 'hmm', 'hm', 'mmm', 'хм', 'ммм'];
const LANGUAGE_FILLERS = { en: ['um', 'ah', 'eh'], de: ['äh', 'ähm'], fr: ['euh'] };
const escapeRegex = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Hesitation words removed from a transcript (language: a code, or undefined for Auto). */
function removeFillerWords(text, language) {
  const base = language?.split(/[-_]/, 1)[0]?.toLowerCase();
  const words = [...UNIVERSAL_FILLERS, ...(base ? (LANGUAGE_FILLERS[base] ?? []) : [])];
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.map(escapeRegex).join('|')})(?![\\p{L}\\p{N}_])[,.]?`, 'giu');
  return String(text).replace(pattern, '')
    .replace(/[^\S\r\n]{2,}/g, ' ')
    .replace(/[^\S\r\n]*([\r\n])[^\S\r\n]*/g, '$1')
    .trim();
}

/** The final byte count can arrive before the file is written. */
const downloadPercent = (downloaded, size) => Math.min(99, Math.floor(((downloaded || 0) * 100) / size));

function formatModelSize(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n === 0) return '0 MB';
  return `${Math.max(1, Math.round(n / 1e6))} MB`;
}

/** "de" → "German" (in the app's language when given). */
function languageName(code, locale = 'en') {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) || code;
  } catch { return code; }
}

/** How dictated words are added after `before`. */
const joinSpoken = (before, text) => (before && !/\s$/.test(before) ? ' ' : '') + text;

/** What the live preview shows: the settled words and the guess for the rest. */
const previewText = (p) => (p ? [p.committed, p.tentative].map((s) => String(s || '').trim()).filter(Boolean).join(' ') : '');

module.exports = {
  DEFAULT_LANGUAGES,
  DEVICES,
  UNLOAD,
  MAX_RECORDING_SECONDS,
  SETTINGS_VERSION,
  speechSettings,
  userLanguages,
  recommendSpeechModels,
  filterSpeechModels,
  defaultSpeechModel,
  effectiveSpeechLanguage,
  nativeSpeechLanguage,
  removeFillerWords,
  downloadPercent,
  formatModelSize,
  languageName,
  joinSpoken,
  previewText,
};
