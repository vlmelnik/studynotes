'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { claudeCatalog, codexCatalog, agyCatalog, chatSelection, effortLabel, migrateAiButton, providerOn, selectSource } = require('../../../src/shared/chat-models');

const EFFORTS = ['low', 'medium', 'high'];
const claudeList = [
  { value: 'default', resolvedModel: 'claude-big-2', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'big', resolvedModel: 'claude-big-2', displayName: 'Big 2', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'quick', resolvedModel: 'claude-quick-2', displayName: 'Quick 2', supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: 'claude-quick-1', resolvedModel: 'claude-quick-1', displayName: 'Quick 1', overflow: true },
];

test('Claude Code list: the models it reports, the one a plain run uses is the default', () => {
  const c = claudeCatalog(claudeList, { model: 'claude-quick-2', effort: 'medium' }, { big: 'high', quick: 'medium' });
  // "default" is the same model as "big": not listed twice
  assert.deepStrictEqual(c.models.map((m) => m.id), ['big', 'quick', 'claude-quick-1']);
  assert.strictEqual(c.model, 'quick');
  assert.strictEqual(c.effort, 'medium');
  assert.deepStrictEqual(c.models[0], { id: 'big', resolved: 'claude-big-2', name: 'Big 2', efforts: EFFORTS, effort: 'high', more: false });
  assert.deepStrictEqual(c.models[2].efforts, []);
  assert.strictEqual(c.models[2].more, true);
});

test('Claude Code list: an unknown default model stays as its id; "default" stays when nothing else is that model', () => {
  const c = claudeCatalog([claudeList[0], claudeList[2]], { model: 'claude-other', effort: null }, {});
  assert.deepStrictEqual(c.models.map((m) => m.id), ['default', 'quick']);
  assert.strictEqual(c.model, 'claude-other');
  assert.strictEqual(c.effort, '');
});

const codexList = [
  { model: 'gpt-x-sol', displayName: 'GPT-X Sol', hidden: false, isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'low' },
  { model: 'gpt-x-luna', displayName: 'GPT-X Luna', hidden: false, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium' },
  { model: 'gpt-secret', displayName: 'Secret', hidden: true, supportedReasoningEfforts: [] },
];

test('Codex list: hidden models left out; config.toml chooses the default model and effort', () => {
  const c = codexCatalog(codexList, { model: 'gpt-x-luna', model_reasoning_effort: 'low' });
  assert.deepStrictEqual(c.models.map((m) => m.id), ['gpt-x-sol', 'gpt-x-luna']);
  assert.strictEqual(c.model, 'gpt-x-luna');
  assert.strictEqual(c.effort, 'low');
  assert.deepStrictEqual(c.models[0].efforts, ['low', 'high', 'ultra']);
  assert.strictEqual(c.models[1].effort, 'low');
  const plain = codexCatalog(codexList, {});
  assert.strictEqual(plain.model, 'gpt-x-sol');
  assert.strictEqual(plain.effort, '');
  assert.strictEqual(plain.models[1].effort, 'medium');
});

test('Antigravity list: its models, no efforts', () => {
  const c = agyCatalog([{ id: 'gemini-9-pro', name: 'Gemini 9 Pro' }]);
  assert.deepStrictEqual(c.models.map((m) => [m.id, m.name, m.efforts.length]), [['gemini-9-pro', 'Gemini 9 Pro', 0]]);
  assert.strictEqual(c.model, '');
});

test('selection: nothing chosen → shows the CLI defaults and sends neither', () => {
  const c = codexCatalog(codexList, {});
  const s = chatSelection(c, '', '');
  assert.deepStrictEqual([s.id, s.name, s.effort, s.efforts], ['gpt-x-sol', 'GPT-X Sol', 'low', ['low', 'high', 'ultra']]);
  assert.deepStrictEqual(s.send, { model: '', effort: '' });
});

test('selection: a chosen model or effort is sent as shown; an effort the model lacks is not', () => {
  const c = codexCatalog(codexList, { model: 'gpt-x-sol', model_reasoning_effort: 'ultra' });
  const luna = chatSelection(c, 'gpt-x-luna', 'ultra');
  assert.strictEqual(luna.effort, 'medium');
  assert.deepStrictEqual(luna.send, { model: 'gpt-x-luna', effort: 'medium' });
  const effortOnly = chatSelection(c, '', 'high');
  assert.deepStrictEqual(effortOnly.send, { model: '', effort: 'high' });
  assert.strictEqual(effortOnly.name, 'GPT-X Sol');
});

test('selection: without a list (CLI not asked or too old) the saved choice goes through unchanged', () => {
  const s = chatSelection(null, 'sonnet', 'high');
  assert.deepStrictEqual([s.name, s.effort, s.efforts, s.send], ['sonnet', 'high', [], { model: 'sonnet', effort: 'high' }]);
  assert.strictEqual(chatSelection(null, '', '').name, 'Default');
});

test('selection: a saved model the list no longer has is still sent, without a made-up effort', () => {
  const c = codexCatalog(codexList, {});
  const s = chatSelection(c, 'gpt-old', 'high');
  assert.deepStrictEqual([s.name, s.effort, s.send], ['gpt-old', '', { model: 'gpt-old', effort: '' }]);
});

test('old settings keep installed assistants and remember the API and local choices separately', () => {
  const ai = migrateAiButton({ enabled: true, via: 'api', provider: 'openai', model: 'cloud', ccPath: 'custom' });
  assert.ok(['claude', 'codex', 'agy'].every((e) => providerOn(ai, e)));
  selectSource(ai, 'local');
  assert.equal(ai.model, '');
  ai.model = 'offline';
  selectSource(ai, 'codex');
  assert.equal(ai.via, 'claudecode');
  assert.equal(ai.engine, 'codex');
  selectSource(ai, 'api');
  assert.deepStrictEqual([ai.provider, ai.model, ai.ccPath], ['openai', 'cloud', 'custom']);
  selectSource(ai, 'local');
  assert.deepStrictEqual([ai.provider, ai.model], ['local', 'offline']);
  const old = { provider: 'local', model: 'old', via: 'local' };
  selectSource(old, 'api');
  assert.equal(old.model, '');
  selectSource(old, 'local');
  assert.equal(old.model, 'old');
});

test('effort labels', () => {
  assert.deepStrictEqual(['low', 'high', 'xhigh', 'ultra', ''].map(effortLabel), ['Low', 'High', 'Extra high', 'Ultra', '']);
});

test('an AI button switched off in an older version stays off', () => {
  assert.equal(migrateAiButton({ enabled: false, via: 'api' }).buttonOff, true);
  // saved on, never saved, or already saved by this version: left alone
  assert.equal(migrateAiButton({ enabled: true }).buttonOff, undefined);
  assert.equal(migrateAiButton({ engine: 'codex' }).buttonOff, undefined);
  assert.equal(migrateAiButton({ enabled: false, buttonOff: false }).buttonOff, false);
  assert.equal(migrateAiButton(undefined), undefined);
});
