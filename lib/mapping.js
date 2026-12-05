'use strict';

/**
 * Fan speed (0-100, HomeKit RotationSpeed) <-> controller "percent".
 *
 * The controller's percent is the perceptual 0-100 scale its on-screen arc uses
 * (not linear dB). The fan covers only the SAFE part of it: fan 100% is the
 * controller's safety limit (or a lower configured cap), fan 0% is the bottom
 * of the scale. Nothing above the cap can ever be requested.
 */

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

/** Effective top of the fan range, in controller percent. */
function topPercent(safetyLimitPercent, maxPercent) {
  if (typeof safetyLimitPercent !== 'number' || !(safetyLimitPercent > 0)) {
    return null; // unknown -> callers must refuse to write
  }
  if (typeof maxPercent === 'number' && maxPercent > 0) {
    return Math.min(safetyLimitPercent, maxPercent);
  }
  return safetyLimitPercent;
}

/** Controller percent -> fan speed (integer 0-100), clamped to the safe range. */
function fanFromPercent(percent, top) {
  if (typeof percent !== 'number' || !top) {
    return 0;
  }
  return Math.round(clamp((percent / top) * 100, 0, 100));
}

/** Fan speed -> controller percent, never above `top`. */
function percentFromFan(fan, top) {
  const f = Number(fan);
  if (!Number.isFinite(f) || !top) {
    return 0;
  }
  const p = (clamp(f, 0, 100) / 100) * top;
  return Math.round(clamp(p, 0, top) * 100) / 100;
}

module.exports = { clamp, topPercent, fanFromPercent, percentFromFan };
