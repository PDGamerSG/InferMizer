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
test('the downloadable template opens without changes', () => {
  const { parse, header } = require('../src/usage');
  const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/app.js'), 'utf8');
  const example = app.match(/InferUsage\.header \+ '\\n(.+?)\\n'/)[1];
  assert.equal(parse(header + '\n' + example + '\n').length, 1);
});
test('sample data includes one workload on hold because quality fell', () => {
  const { detectAll } = require('../src/drift');
  const list = rows(), found = detectAll(list);
  const falling = analyze(list).workloads.filter(item => found.get(item.key).status === 'Worse');
  assert.deepEqual(falling.map(item => [item.task, item.status]), [['Invoice extraction', 'Recent failures']]);
});
