'use strict';
// Asking the CLIs for their models, with small stand-in processes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { askClaude, askCodex } = require('../../../src/main/chat-models');
const { codexArgs } = require('../../../src/main/codex-chat');
const { findBin } = require('../../../src/main/chat-runner');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sn-models-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const fixtures = path.join(__dirname, '..', '..', 'e2e', 'fixtures');
function fake(name) {
  const script = path.join(fixtures, name + '.js');
  if (process.platform !== 'win32') return script;
  const bin = path.join(dir, name + '.cmd');
  fs.writeFileSync(bin, '@"' + process.execPath + '" "' + script + '" %*\r\n');
  return bin;
}

test('Claude Code is asked over its control protocol, without a prompt', async () => {
  const c = await askClaude(fake('fake-claude'), dir);
  assert.deepEqual(c.models.map((m) => m.name), ['Opus T', 'Sonnet T', 'Haiku T', 'Opus T0']);
  assert.equal(c.model, 'sonnet');
  assert.equal(c.effort, 'high');
  assert.equal(c.models.find((m) => m.id === 'opus').effort, 'medium');
  // a model the CLI refuses is not offered ("Paid T" above); the ones after it are still asked
  assert.equal(c.models.find((m) => m.id === 'claude-opus-t0').effort, 'medium');
});

test('a CLI that dies halfway refused nothing: every listed model stays', async () => {
  process.env.FAKE_CLAUDE_DIE = '1';
  try {
    const c = await askClaude(fake('fake-claude'), dir);
    assert.deepEqual(c.models.map((m) => m.name), ['Opus T', 'Sonnet T', 'Haiku T', 'Paid T', 'Opus T0']);
  } finally { delete process.env.FAKE_CLAUDE_DIE; }
});

test('a CLI is left to end by itself once its input is closed', async () => {
  const bye = path.join(dir, 'bye.txt');
  process.env.FAKE_CLAUDE_BYE = bye;
  try {
    await askClaude(fake('fake-claude'), dir);
    for (let i = 0; i < 40 && !fs.existsSync(bye); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.existsSync(bye));
  } finally { delete process.env.FAKE_CLAUDE_BYE; }
});

test('Codex is asked through its app server', async () => {
  const c = await askCodex(fake('fake-codex'), dir);
  assert.deepEqual(c.models.map((m) => m.id), ['gpt-t-sol', 'gpt-t-luna']);
  assert.deepEqual([c.model, c.effort], ['gpt-t-sol', 'medium']);
});

test('a CLI that cannot list models fails instead of hanging', async () => {
  const bin = path.join(dir, process.platform === 'win32' ? 'old.cmd' : 'old.sh');
  fs.writeFileSync(bin, process.platform === 'win32' ? '@exit /b 2\r\n' : '#!/bin/sh\nexit 2\n', { mode: 0o755 });
  await assert.rejects(askClaude(bin, dir));
  await assert.rejects(askCodex(bin, dir));
});

test('codex exec gets the chosen reasoning effort, nothing odd', () => {
  const bridge = { command: 'c' };
  assert.ok(codexArgs({ bridge, effort: 'xhigh' }).includes('model_reasoning_effort="xhigh"'));
  assert.ok(!codexArgs({ bridge, effort: 'x";rm' }).some((a) => a.startsWith('model_reasoning_effort')));
  assert.ok(!codexArgs({ bridge }).some((a) => a.startsWith('model_reasoning_effort')));
});

test('under test (STUDYNOTES_TEST) an installed CLI is never picked up, only the given one', () => {
  const name = process.platform === 'win32' ? 'sncli.cmd' : 'sncli';
  const installed = path.join(dir, name);
  fs.writeFileSync(installed, '');
  const was = process.env.STUDYNOTES_TEST;
  try {
    delete process.env.STUDYNOTES_TEST;
    assert.equal(findBin('sncli', '', [installed]), installed);
    process.env.STUDYNOTES_TEST = '1';
    assert.equal(findBin('sncli', '', [installed]), null);
    assert.equal(findBin('sncli', installed, []), installed);
  } finally {
    if (was === undefined) delete process.env.STUDYNOTES_TEST; else process.env.STUDYNOTES_TEST = was;
  }
});
