const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, percentile, difference } = require('../src/performance');

const pair = (current, candidate, task = 'T') => ({ task, currentModel:'big', candidateModel:'small', current, candidate });
const answer = (milliseconds, costMicros) => ({ text:'x', milliseconds, costMicros });

test('percentiles use real observations', () => {
  const values = Array.from({ length:100 }, (_, i) => 100 - i);
  assert.equal(percentile(values, 0.5), 50);
  assert.equal(percentile(values, 0.95), 95);
  assert.equal(percentile([], 0.5), null);
});
test('the paired difference is not the difference of medians', () => {
  const item = summarize([[100, 90], [200, 190], [900, 890]].map(([a, b]) => pair(answer(a, 1), answer(b, 1))))[0];
  assert.equal(item.change.median, -10);
  assert.equal(item.change.low, null);
});
test('the interval covers the median and shrinks with data', () => {
  const values = n => Array.from({ length:n }, (_, i) => i - n / 2);
  const small = difference(values(20)), large = difference(values(2000));
  assert.ok(small.low <= small.median && small.high >= small.median);
  assert.ok((large.high - large.low) / 2000 < (small.high - small.low) / 20);
  const { low, high } = difference(Array.from({ length:100 }, (_, i) => i + 1));
  assert.deepEqual([low, high], [40, 61]);
});
test('failed calls are counted but do not look fast or cheap', () => {
  const [item] = summarize([pair(answer(100, 1000), answer(50, 100)), pair(answer(100, 1000), { error:'timeout', milliseconds:null, costMicros:null })]);
  assert.deepEqual([item.pairs, item.timed, item.priced, item.candidateStats.failed], [2, 1, 1, 1]);
  assert.equal(item.candidateStats.costPerThousand, 100000);
  assert.equal(item.costChange, -0.9);
});
test('unknown times and costs stay unknown', () => {
  const [item] = summarize([pair({ text:'a', milliseconds:null }, { text:'b' })]);
  assert.deepEqual([item.currentStats.p50, item.currentStats.costPerThousand, item.costChange, item.change.median], [null, null, null, null]);
});
test('tasks are kept apart', () => assert.equal(summarize([pair(answer(1, 1), answer(1, 1), 'A'), pair(answer(1, 1), answer(1, 1), 'B')]).length, 2));
