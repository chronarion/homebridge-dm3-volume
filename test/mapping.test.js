'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { topPercent, fanFromPercent, percentFromFan } = require('../lib/mapping');

const LIMIT = 69.2; // what the live controller reports today

test('top of range is the safety limit, optionally lowered, never raised', () => {
  assert.equal(topPercent(LIMIT), LIMIT);
  assert.equal(topPercent(LIMIT, 50), 50);
  assert.equal(topPercent(LIMIT, 90), LIMIT);
  assert.equal(topPercent(null), null);
  assert.equal(topPercent(0), null);
});

test('no fan value maps above the cap', () => {
  for (let fan = -50; fan <= 200; fan++) {
    const p = percentFromFan(fan, LIMIT);
    assert.ok(p >= 0 && p <= LIMIT, `fan ${fan} -> ${p}`);
  }
  assert.equal(percentFromFan(100, LIMIT), LIMIT);
  assert.equal(percentFromFan(0, LIMIT), 0);
  assert.equal(percentFromFan(Number.NaN, LIMIT), 0);
});

test('levels above the safe range show as 100%, below as 0%', () => {
  assert.equal(fanFromPercent(85, LIMIT), 100);
  assert.equal(fanFromPercent(-5, LIMIT), 0);
  assert.equal(fanFromPercent(null, LIMIT), 0);
});

test('fan -> percent -> fan round-trips through the controller 0.1% rounding', () => {
  for (let fan = 0; fan <= 100; fan++) {
    const controllerPercent = Math.round(percentFromFan(fan, LIMIT) * 10) / 10;
    assert.equal(fanFromPercent(controllerPercent, LIMIT), fan, `fan ${fan}`);
  }
});

test('current live level maps sensibly', () => {
  // live controller: 36.9% of arc (-39.80 dB)
  assert.equal(fanFromPercent(36.9, LIMIT), 53);
});
