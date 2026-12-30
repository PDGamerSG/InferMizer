'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { steady, noticed } = require('./hold');

test('the hold because of recent failures depends on the number of checks a day', () => {
  const [few, many] = [20, 100].map(perDay => steady(0.95, perDay, { runs: 200 }).held);
  assert.ok(few > 0.08 && few < 0.22, few);
  assert.ok(many > 0.35 && many < 0.65, many);
  assert.ok(steady(0.99, 20, { runs: 200 }).held < 0.01);
});
test('it notices a fall, and often holds a model that did not fall', () => {
  assert.ok(noticed(0.97, 0.85, 20, { runs: 200 }).now > 0.95);
  const { now, fell } = noticed(0.95, 0.95, 20, { runs: 200 });
  assert.ok(now > 0.5 && fell < 0.25, now + ' ' + fell);
});
