'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { CAPABILITY_KEYS, desktopCapabilities, allOffCapabilities, hasCap } = require('../../../src/shared/capabilities');

const EXPECTED_KEYS = [
  'fillSign',
  'externalPdf',
  'send',
  'windowsInk',
  'inkToText',
  'bgRemove',
  'googleOcr',
  'driveSync',
  'backups',
  'chooseLibraryFolder',
  'reader',
  'study',
  'stickers',
];

test('CAPABILITY_KEYS contains the expected capability names', () => {
  assert.deepEqual(CAPABILITY_KEYS, EXPECTED_KEYS);
});

test('desktopCapabilities enables all features on Windows and gates windowsInk by platform', () => {
  const win = desktopCapabilities('win32');
  assert.deepEqual(Object.keys(win), EXPECTED_KEYS);
  for (const k of EXPECTED_KEYS) assert.equal(win[k], true, `win32.${k}`);

  const linux = desktopCapabilities('linux');
  assert.deepEqual(Object.keys(linux), EXPECTED_KEYS);
  for (const k of EXPECTED_KEYS) {
    assert.equal(linux[k], k !== 'windowsInk', `linux.${k}`);
  }

  const mac = desktopCapabilities('darwin');
  assert.equal(mac.windowsInk, false);
  assert.equal(mac.send, true);
});

test('allOffCapabilities sets every capability to false', () => {
  const off = allOffCapabilities();
  assert.deepEqual(Object.keys(off), EXPECTED_KEYS);
  for (const k of EXPECTED_KEYS) assert.equal(off[k], false, `off.${k}`);
});

test('hasCap reads info.capabilities and defaults to true when omitted', () => {
  assert.equal(hasCap({ capabilities: allOffCapabilities() }, 'send'), false);
  assert.equal(hasCap({ capabilities: desktopCapabilities('win32') }, 'windowsInk'), true);
  assert.equal(hasCap({ capabilities: desktopCapabilities('linux') }, 'windowsInk'), false);
  assert.equal(hasCap(null, 'send'), true);
  assert.equal(hasCap({}, 'send'), true);
});
