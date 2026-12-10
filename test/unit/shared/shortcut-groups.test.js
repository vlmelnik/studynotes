'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { commands, commandGroups, shortcutOwner } = require('../../../src/shared/shortcuts');
const { words } = require('../../../src/shared/i18n-ru');

test('every command is listed in exactly one section, and the sections have Russian titles', () => {
  const listed = commandGroups.flatMap(([, ids]) => ids);
  assert.deepStrictEqual([...listed].sort(), Object.keys(commands).sort());
  for (const [title] of commandGroups) assert.ok(words[title], `RU: ${title}`);
});

test('shortcutOwner names the command that already uses a key', () => {
  assert.strictEqual(shortcutOwner({}, 'liveInk', 'Ctrl+E'), 'study');
  assert.strictEqual(shortcutOwner({ study: 'Ctrl+Shift+E' }, 'liveInk', 'Ctrl+E'), null);
  assert.strictEqual(shortcutOwner({ study: 'Ctrl+Shift+E' }, 'liveInk', 'Ctrl+Shift+E'), 'study');
  assert.strictEqual(shortcutOwner({}, 'pen', 'P'), null, 'its own key is no conflict');
  assert.strictEqual(shortcutOwner({}, 'liveInk', 'Ctrl+C'), null, 'a fixed key belongs to no command');
});
