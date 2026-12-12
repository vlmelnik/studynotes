// Models and reasoning efforts of the chat's assistants, as the installed CLIs
// report them (asked in src/main/chat-models.js), and what the model picker
// shows and sends. Pure, no names of models in here.
//
// A catalog: { models: [{ id, resolved, name, efforts, effort, more }], model, effort }
//   id      what the CLI takes as --model; efforts: the levels it accepts for it
//   effort  (per model) its own default; (catalog) the one a plain run uses
//   model   (catalog) the model a plain run uses

const levels = (list) => (Array.isArray(list) ? list.filter((e) => typeof e === 'string') : []);

/** Claude Code: the models of its `initialize` answer, what a plain run applies, and each model's default effort. */
function claudeCatalog(list, applied = {}, efforts = {}) {
  const all = (Array.isArray(list) ? list : []).filter((m) => m && m.value).map((m) => ({
    id: m.value,
    resolved: m.resolvedModel || m.value,
    name: m.value === 'default' ? 'Default' : m.displayName || m.value,
    efforts: m.supportsEffort ? levels(m.supportedEffortLevels) : [],
    effort: efforts[m.value] || '',
    more: !!m.overflow,
  }));
  // "default" is another name for one of the models: listed once
  const models = all.filter((m) => m.id !== 'default' || !all.some((o) => o !== m && !o.more && o.resolved === m.resolved));
  const used = applied.model && (models.find((m) => !m.more && m.resolved === applied.model) || models.find((m) => m.resolved === applied.model || m.id === applied.model));
  return { models, model: used ? used.id : applied.model || '', effort: applied.effort || '' };
}

/** Codex: `model/list` of its app server and `config/read` (config.toml). */
function codexCatalog(list, config = {}) {
  const shown = (Array.isArray(list) ? list : []).filter((m) => m && m.model && !m.hidden);
  const models = shown.map((m) => ({
    id: m.model,
    resolved: m.model,
    name: m.displayName || m.model,
    efforts: levels((m.supportedReasoningEfforts || []).map((e) => e && e.reasoningEffort)),
    // (config.toml sets one effort for every model that has it)
    effort: (m.supportedReasoningEfforts || []).some((e) => e && e.reasoningEffort === config.model_reasoning_effort) ? config.model_reasoning_effort : m.defaultReasoningEffort || '',
    more: false,
  }));
  const def = shown.find((m) => m.isDefault);
  return { models, model: config.model || (def && def.model) || '', effort: config.model_reasoning_effort || '' };
}

/** Antigravity: `agy models` (it has no effort setting). */
function agyCatalog(list) {
  const models = (Array.isArray(list) ? list : []).map((m) => ({ id: m.id, resolved: m.id, name: m.name, efforts: [], effort: '', more: false }));
  return { models, model: '', effort: '' };
}

/**
 * The picker's state for a saved choice ('' = the CLI's own default):
 * { id, name, efforts, effort (shown), send: { model, effort } }.
 * What was chosen is sent exactly as shown; with nothing chosen nothing is sent.
 */
function chatSelection(catalog, model, effort) {
  // without a list (CLI not asked yet, or too old to answer) the saved choice goes through
  if (!catalog || !catalog.models.length) return { id: model || '', name: model || 'Default', efforts: [], effort: effort || '', send: { model: model || '', effort: effort || '' } };
  const want = model || catalog.model;
  const m = catalog.models.find((x) => x.id === want) || catalog.models.find((x) => x.resolved === want);
  const efforts = m ? m.efforts : [];
  const ok = (e) => (e && efforts.includes(e) ? e : '');
  const shown = ok(effort) || ok(model && model !== catalog.model ? '' : catalog.effort) || ok(m && m.effort) || ok(catalog.effort);
  return {
    id: m ? m.id : want || '',
    name: m ? m.name : want || 'Default',
    efforts,
    effort: shown,
    send: { model: model || '', effort: model || ok(effort) ? shown : '' },
  };
}

const LABELS = { xhigh: 'Extra high' };
const effortLabel = (e) => (e ? LABELS[e] || e[0].toUpperCase() + e.slice(1) : '');

/** Saved AI settings of an older version: its "off" meant no AI button, and stays so. */
function migrateAiButton(ai) {
  if (ai && ai.buttonOff === undefined && ai.enabled === false) ai.buttonOff = true;
  return ai;
}

// Absence means enabled for every CLI, including settings saved before the switches.
const providerOn = (ai, engine) => !ai?.providerOff?.[engine];

// Keep the original provider/model pair for the request code and older builds.
// Only swap it when actually switching between the two kinds of server.
function selectSource(ai, source) {
  if (source === 'local' && ai.provider !== 'local') {
    ai.apiProvider = ai.provider;
    ai.apiModel = ai.model;
    ai.provider = 'local';
    ai.model = ai.localModel || '';
  } else if (source === 'api' && ai.provider === 'local') {
    ai.localModel = ai.model;
    ai.provider = ai.apiProvider || '';
    ai.model = ai.apiModel || '';
  }
  if (['claude', 'codex', 'agy'].includes(source)) {
    ai.engine = source;
    ai.via = 'claudecode';
    if (ai.chatOk) ai.chatOk = [...new Set([...ai.chatOk, source])];
  } else ai.via = source === 'desktop' ? 'claude' : source;
}

module.exports = { providerOn, selectSource, claudeCatalog, codexCatalog, agyCatalog, chatSelection, effortLabel, migrateAiButton };
