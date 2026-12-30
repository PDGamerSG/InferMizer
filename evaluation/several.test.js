'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { simulate, normalCut, oneByOne, repeats, breaks } = require('./several');
const { several } = require('./benchmark');

test('the hidden difficulty keeps the pass rate of each candidate', () => {
  for (const [share, value] of [[0.5, 0], [0.9, 1.28155], [0.95, 1.64485]]) assert.ok(Math.abs(normalCut(share) - value) < 1e-3);
});
test('the simulation agrees with the exact calculation for independent candidates', () => {
  const exact = several().find(row => row.candidates === 3), rates = [0.8999, 0.8999, 0.8999];
  for (const [compared, value] of [[1, exact.edgePlain], [3, exact.edgeSplit]]) {
    const found = simulate(rates, { compared, runs: 4000 }).any;
    assert.ok(Math.abs(found - value) < 4 * Math.sqrt(value * (1 - value) / 4000), found + ' against ' + value);
  }
});
test('with the split, wrong approvals stay under 5% when candidates fail on the same questions', () => {
  for (const shared of [0.5, 0.9]) assert.ok(simulate(Array(5).fill(0.8999), { shared, runs: 3000 }).any < 0.05);
});
test('the known ways to break the guarantee are still there, so the guide must name them', () => {
  assert.ok(oneByOne(8) > 0.05);
  assert.ok(repeats(2) > 0.15);
});
test('the guide shows the output of this program', () => {
  const guide = readFileSync(require.resolve('../docs/benchmark.md'), 'utf8');
  assert.ok(guide.includes(breaks(4000).trimEnd()));
  const row = simulate([0.8999, 0.8999, 0.8999], { shared: 0.5 }), line = guide.split('\n').find(text => /^All just below 90% +3 +0\.5 /.test(text));
  assert.ok(line.includes((row.any * 100).toFixed(1) + '%'));
});
