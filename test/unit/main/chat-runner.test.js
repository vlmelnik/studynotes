'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const test = require('node:test');
const { ChatRunner } = require('../../../src/main/chat-runner');

test('chat runner: split JSON events finish a turn once, even when the process later fails', () => {
  const runner = new ChatRunner();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  const emitted = [];
  runner.run({
    id: 'run', name: 'Chat', args: [], launcher: () => child,
    emit: (ev) => emitted.push(ev),
    onEvent(event, turn) {
      turn.sessionId = event.sessionId;
      turn.finish({});
    },
  });

  child.stdout.write('plain log\n{"session');
  assert.deepEqual(emitted, []);
  child.stdout.write('Id":"s1"}\r\n');
  child.stderr.write('late error\n');
  child.emit('close', 1);

  assert.deepEqual(emitted, [{ kind: 'done', sessionId: 's1' }]);
  assert.equal(runner.runs.size, 0);
});
