'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { atLeast, manifestProblem } = require('../../../src/shared/addon-manifest');

test('add-on manifest: version, minApp and pro are checked; a test build counts as its release', () => {
  assert.strictEqual(manifestProblem({ id: 'x', version: '1.0.0', minApp: '1.9.0', pro: true }, '1.9.0'), null);
  assert.strictEqual(manifestProblem({ id: 'x', minApp: '1.9.0' }, '1.9.0-beta.6'), null, 'a 1.9 test build runs 1.9 add-ons');
  assert.strictEqual(manifestProblem({ id: 'x', minApp: '1.10.0' }, '1.9.3'), 'needs StudyNotes 1.10.0 or newer');
  assert.strictEqual(manifestProblem({ id: 'x' }, '1.9.0'), null, 'all fields are optional (older add-ons)');
  assert.match(manifestProblem({ id: 'x', version: 'one' }, '1.9.0'), /bad version/);
  assert.match(manifestProblem({ id: 'x', pro: 'yes' }, '1.9.0'), /pro/);
  assert.strictEqual(atLeast('2.0.0', '1.99.0'), true);
  assert.strictEqual(atLeast('1.8.9', '1.9.0'), false);
});
