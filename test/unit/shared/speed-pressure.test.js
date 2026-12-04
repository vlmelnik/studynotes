'use strict';
const test = require('node:test');
const assert = require('node:assert');

test('speedToPressure: slow is thicker, fast is thinner, normal is neutral and clamped', () => {
  const { speedToPressure, P_MIN, P_MAX, V_MIN, V_MAX, V_MID } = require('../../../src/shared/speed-pressure');
  assert.strictEqual(speedToPressure(0), P_MAX);
  assert.strictEqual(speedToPressure(-1), P_MAX);
  assert.strictEqual(speedToPressure(V_MIN), P_MAX);
  assert.ok(Math.abs(speedToPressure(V_MID) - 0.5) < 1e-9, `expected 0.5 at V_MID, got ${speedToPressure(V_MID)}`);
  assert.strictEqual(speedToPressure(V_MAX), P_MIN);
  assert.strictEqual(speedToPressure(10), P_MIN);
  assert.strictEqual(speedToPressure(Infinity), P_MIN);
  assert.strictEqual(speedToPressure(NaN), 0.5);

  const samples = [0.05, 0.15, 0.35, 0.5, 0.8, 1.2, 1.85].map(speedToPressure);
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i] < samples[i - 1], `not strictly decreasing: ${samples}`);
  }
  assert.ok(P_MIN > 0 && P_MAX < 1 && P_MIN < 0.5 && P_MAX > 0.5);
});

test('combinePressure: real pressure dominates, speed nudges gently and stays clamped', () => {
  const { combinePressure, P_MIN, P_MAX } = require('../../../src/shared/speed-pressure');
  const slow = combinePressure(0.5, P_MAX);
  const mid = combinePressure(0.5, 0.5);
  const fast = combinePressure(0.5, P_MIN);
  assert.ok(slow > mid && mid > fast, `${slow} > ${mid} > ${fast}`);
  // Real pressure dominates over speed
  const heavyFast = combinePressure(0.85, P_MIN);
  const lightSlow = combinePressure(0.15, P_MAX);
  assert.ok(heavyFast > lightSlow, `heavyFast ${heavyFast} should exceed lightSlow ${lightSlow}`);
  // Clamping
  assert.ok(combinePressure(0, P_MIN) >= 0.05);
  assert.ok(combinePressure(2, P_MAX) <= 1);
});

test('SpeedPressure: exponential smoothing damps spikes, handles dt=0, separates slow vs fast', () => {
  const { SpeedPressure, P_MIN, P_MAX } = require('../../../src/shared/speed-pressure');

  // Slow drag (~0.1 px/ms): starts neutral, rises smoothly toward thick
  const slow = new SpeedPressure();
  const s0 = slow.push(0, 0, 0);
  assert.ok(Math.abs(s0 - 0.5) < 1e-9);
  let lastSlow = s0;
  for (let i = 1; i <= 15; i++) lastSlow = slow.push(i * 1.6, 0, i * 16);
  assert.ok(lastSlow > 0.68 && lastSlow <= P_MAX, `slow=${lastSlow}`);

  // Fast drag (~2.0 px/ms): starts neutral, falls smoothly toward thin
  const fast = new SpeedPressure();
  const f0 = fast.push(0, 0, 0);
  const f1 = fast.push(32, 0, 16);
  // Exponential smoothing: single sample must not slam straight to P_MIN
  assert.ok(f1 < f0 && f1 > P_MIN + 0.05, `f0=${f0}, f1=${f1}`);
  let lastFast = f1;
  for (let i = 2; i <= 15; i++) lastFast = fast.push(i * 32, 0, i * 16);
  assert.ok(lastFast < 0.25 && lastFast >= P_MIN, `fast=${lastFast}`);

  // Coalesced events with dt = 0 do not produce NaN or drop distance
  const coal = new SpeedPressure();
  coal.push(0, 0, 100);
  const sameT = coal.push(10, 0, 100);
  assert.ok(Number.isFinite(sameT) && Math.abs(sameT - 0.5) < 1e-9);
  const after = coal.push(32, 0, 116); // full 32 px over 16 ms = 2 px/ms
  assert.ok(after < 0.48, `after coalesced=${after}`);

  // Real pen pressure mode combines both
  const penSlow = new SpeedPressure();
  const penFast = new SpeedPressure();
  let ps = 0, pf = 0;
  for (let i = 0; i <= 12; i++) {
    ps = penSlow.push(i * 1.5, 0, i * 16, 0.6);
    pf = penFast.push(i * 32, 0, i * 16, 0.6);
  }
  assert.ok(ps > pf && ps > 0.6 && pf < 0.6, `penSlow=${ps}, penFast=${pf}`);
});
