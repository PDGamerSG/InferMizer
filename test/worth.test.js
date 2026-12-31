const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../src/engine');
const { estimate } = require('../src/worth');

const row = { current: 'Large', candidate: 'Small', requests: 1000, cost: 2e6, candidateCost: 200000, checked: 100, passed: 96, critical: 0 };
const workload = (changes = {}) => {
  const item = { ...row, ...changes };
  return { ...item, ...decide(item) };
};

test('without a price, show both break-even prices from the unrounded shares', () => {
  const item = workload(), result = estimate(item);
  assert.equal(result.saving, 1800000);
  assert.equal(result.perRequest, 1800);
  assert.equal(result.measured.limit, 45000);
  assert.equal(result.highest.limit, 1800 / (1 - item.bound));
  assert.equal(result.price, undefined);
  assert.deepEqual(estimate(item, '  '), result);
});

test('compare both costs to the period saving, including an exact tie', () => {
  const item = workload(), result = estimate(item, '.02');
  assert.equal(result.price, 20000);
  assert.equal(result.measured.cost, 800000);
  assert.equal(result.highest.cost, Math.round(20e6 * (1 - item.bound)));
  assert.equal(result.perThousand, 90);
  assert.equal(result.outcome, 'depends');
  assert.equal(estimate(item, '0.045').outcome, 'loss');
  assert.equal(estimate(item, '0.01').outcome, 'pays');
  assert.equal(estimate(item, '0').outcome, 'pays');
  assert.equal(estimate(item, '0').perThousand, null);
});

test('skip unknown shares, serious mistakes and models with no price advantage', () => {
  for (const change of [{ checked: 0, passed: 0 }, { critical: 1 }, { otherCritical: 1 }, { unmatched: 1 },
    { candidateCost: row.cost }, { candidateCost: row.cost + 1 }]) {
    assert.equal(estimate(workload(change), '1'), null);
  }
});

test('perfect checks give only the highest share, and repeated questions can give part of a failure', () => {
  const perfect = estimate(workload({ passed: 100 }), '1');
  assert.equal(perfect.measured, null);
  assert.ok(perfect.highest.cost > 0);
  assert.equal(estimate(workload({ passed: 99.5 })).measured.limit, 360000);
});

test('keep micro-dollars and large amounts, without rounding a rate before comparing', () => {
  const tiny = estimate(workload({ cost: 1, candidateCost: 0, requests: 10, checked: 10, passed: 9 }), '0.000001');
  assert.equal(tiny.price, 1);
  assert.equal(tiny.perRequest, 0.1);
  assert.equal(tiny.outcome, 'loss');
  const large = estimate(workload(), '1000000000.123456');
  assert.equal(large.price, 1000000000123456);
  assert.ok(large.measured.cost > 39e15);
  assert.ok(large.perThousand > 0);
});

test('reject invalid prices without producing a result', () => {
  for (const input of ['-1', 'abc', '1x', '.', '0.0000001', '1e3', 'Infinity', '1.2.3']) {
    const result = estimate(workload(), input);
    assert.ok(result.problem, input);
    assert.equal(result.outcome, undefined);
  }
});

test('a price cannot approve a switch or take an approval away', () => {
  for (const item of [workload(), workload({ checked: 1000, passed: 960 })]) {
    const before = decide(item);
    assert.equal(before.status === 'Recommend', item.checked === 1000);
    for (const price of ['', '0', '100']) {
      estimate(Object.freeze(item), price);
      assert.deepEqual(decide(item), before);
    }
  }
});
