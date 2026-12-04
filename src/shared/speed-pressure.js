'use strict';
// Speed-dependent stroke pressure (pure, no DOM or Node APIs).
// Slow pointer movement → slightly thicker (higher pressure);
// fast movement → thinner (lower pressure).
// Speed is in CSS pixels per millisecond (1 px/ms = 1000 px/s).

const V_MIN = 0.05;       // px/ms: slowest speed (clamped to P_MAX)
const V_MAX = 1.85;       // px/ms: fastest speed (clamped to P_MIN)
const V_MID = 0.5;        // px/ms: normal writing speed → neutral 0.5
const V_CAP = 4.0;        // px/ms: cap instantaneous spikes before smoothing
const P_MIN = 0.12;       // simulated pressure at max speed (~-25 % width)
const P_MAX = 0.88;       // simulated pressure at min speed (~+25 % width)
const SPEED_WEIGHT = 0.2; // share of speed when real pen pressure is present
const DEFAULT_TAU = 40;   // exponential smoothing time constant (ms)

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Map pointer speed (px/ms) to a gentle simulated pressure in [P_MIN, P_MAX]. */
function speedToPressure(speed) {
  if (Number.isNaN(speed)) return 0.5;
  if (speed <= V_MIN) return P_MAX;
  if (speed >= V_MAX) return P_MIN;
  const u = (speed - V_MIN) / (V_MAX - V_MIN);
  return P_MAX - (P_MAX - P_MIN) * Math.sqrt(u);
}

/** Combine real pen pressure (mostly) with speed-simulated pressure (a little). */
function combinePressure(realPressure, speedPressure, weight = SPEED_WEIGHT) {
  const r = clamp(Number.isFinite(realPressure) ? realPressure : 0.5, 0.05, 1);
  const s = clamp(Number.isFinite(speedPressure) ? speedPressure : 0.5, P_MIN, P_MAX);
  return clamp(r * (1 - weight) + s * weight, 0.05, 1);
}

/** Exponentially smoothed speed → pressure tracker for one stroke. */
class SpeedPressure {
  constructor({ tau = DEFAULT_TAU, initialSpeed = V_MID, speedWeight = SPEED_WEIGHT } = {}) {
    this.tau = tau;
    this.speed = initialSpeed;
    this.speedWeight = speedWeight;
    this.x = null;
    this.y = null;
    this.t = null;
  }

  /** Feed (x, y) in CSS px, timestamp t in ms, and optional real pen pressure (or null). */
  push(x, y, t, realPressure = null) {
    if (this.x === null) {
      this.x = x; this.y = y; this.t = t;
    } else {
      const dt = t - this.t;
      if (dt > 0) {
        const v = Math.min(Math.hypot(x - this.x, y - this.y) / dt, V_CAP);
        const alpha = 1 - Math.exp(-Math.min(dt, 200) / this.tau);
        this.speed += alpha * (v - this.speed);
        this.x = x; this.y = y; this.t = t;
      }
    }
    const sim = speedToPressure(this.speed);
    return realPressure == null ? sim : combinePressure(realPressure, sim, this.speedWeight);
  }
}

module.exports = { speedToPressure, combinePressure, SpeedPressure, P_MIN, P_MAX, V_MIN, V_MAX, V_MID, SPEED_WEIGHT };
