const test = require('node:test');
const assert = require('node:assert/strict');
const { rows } = require('../src/sample');
const { analyze } = require('../src/engine');
const { evidence } = require('../src/policy');

test('sample data is repeatable and internally consistent', () => {
  const list = rows();
  assert.deepEqual(list, rows());
  for (const row of list) {
    assert.ok(row.passed >= 0 && row.passed <= row.checked);
    assert.ok(row.critical <= row.checked - row.passed);
    for (const key of ['requests','cost','candidateCost','checked']) assert.ok(Number.isSafeInteger(row[key]));
  }
});
test('sample data shows every stage', () => {
  const stages = new Set(analyze(rows()).workloads.map(item => evidence(item).stage));
  assert.deepEqual([...stages].sort(), ['Not ready','Not tested','Promising','Ready']);
});
