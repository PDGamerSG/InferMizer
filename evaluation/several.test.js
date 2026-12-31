'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { simulate, normalCut, later, copies, budget } = require('./several');
const { standing } = require('../src/engine');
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
test('later candidates and near copies stay under 5%, and did not before', () => {
  for (const start of [31122026, 7]) {
    assert.ok(later(8, { before: true, start }).wrong > 0.07 && later(8, { start }).wrong < 0.05);
    assert.ok(copies(2, { before: true, start }) > 0.15 && copies(2, { start }) < 0.05);
  }
});
test('the parts of the 5% never add up to more, at any target', () => {
  for (const threshold of [0.8, 0.85, 0.9, 0.95, 0.99]) {
    const below = threshold ** 19, day = i => '2026-01-' + String(i + 10);
    // The level that an approval really has, from the part of the weight above the target.
    const level = penalty => (1 - below) / (20 * penalty - below);
    for (const size of [1, 3]) {
      const list = Array.from({ length: 30 }, (_, i) => ({ candidate: 'm' + i, since: day(Math.floor(i / size)) }));
      const total = list.reduce((sum, item) => sum + level(standing(list, item.candidate, threshold).penalty), 0);
      assert.ok(total <= 0.05 + 1e-12, threshold + ' gives ' + total);
      // After a first group of three, later groups can spend at most a third of the rest.
      const expected = size * level(size) + (0.05 - level(1)) * (1 / size - 1 / list.length);
      assert.ok(Math.abs(total - expected) < 1e-12);
    }
  }
});
test('dropping hopeless candidates finds the good one more often', () => {
  const all = budget(0.85, { drop: false, runs: 600 }), fewer = budget(0.85, { drop: true, runs: 600 });
  assert.ok(fewer.found > all.found + 0.05 && fewer.wrong < 0.05);
});
test('the guide shows the output of this program', () => {
  const guide = readFileSync(require.resolve('../docs/benchmark.md'), 'utf8'), shown = guide.split('Seed 31122026\n')[1].split('~~~')[0].split('\n');
  const pct = value => (value * 100).toFixed(1) + '%';
  assert.ok(shown[1].includes('8 models   ' + pct(later(8, { before: true }).wrong)));
  assert.ok(shown[2].includes('8 models   ' + pct(later(8).wrong)));
  assert.ok(shown[8].includes('2 times   ' + pct(copies(2))));
  const row = simulate([0.8999, 0.8999, 0.8999], { shared: 0.5 }), line = guide.split('\n').find(text => /^All just below 90% +3 +0\.5 /.test(text));
  assert.ok(line.includes(pct(row.any)));
});
