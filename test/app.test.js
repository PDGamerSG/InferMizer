const test = require('node:test');
const assert = require('node:assert/strict');
const { analyze, policy: base } = require('../src/engine');
const { compare, sweep } = require('../src/policy');
const { detectAll } = require('../src/drift');
const { rows } = require('../src/sample');
const { parse, demoCSV } = require('../src/usage');
const { route, list, search, sort, totals, actions, explain, verdict } = require('../src/workloads');

const entries = (data, options = {}) => list(analyze(data, options), options.limits || base, detectAll(data));

test('reads a view and a workload number from the address', () => {
  assert.deepEqual(route(''), { view: 'overview', number: 0 });
  assert.deepEqual(route('#workloads/3'), { view: 'workloads', number: 3 });
  assert.equal(route('#plan').view, 'plan');
  assert.deepEqual(route('#people/3'), { view: 'people', number: 0 });
  for (const hash of ['#main', '#workloads/x', '#constructor', '#workloads/3/4']) assert.equal(route(hash), null);
});

test('workload numbers do not change with the filters', () => {
  const all = entries(rows()), some = entries(rows(), { employee: 'Rahul', days: 7 });
  assert.equal(new Set(all.map(entry => entry.number)).size, all.length);
  for (const { item, number } of some) assert.equal(all.find(entry => entry.item.key === item.key).number, number);
});

test('searches every label and sorts without losing the order of equal values', () => {
  const all = entries(rows());
  assert.deepEqual(search(all, ' rahul  DEBUG ').map(entry => entry.item.task), ['Complex debugging']);
  assert.equal(search(all, '').length, all.length);
  const costs = sort(all, 'spend', true).map(entry => entry.item.cost);
  assert.deepEqual(costs, [...costs].sort((a, b) => b - a));
  const ready = all.filter(entry => entry.proof.stage === 'Ready');
  assert.deepEqual(sort(all, 'stage', false).slice(0, ready.length), ready);
});

test('workload totals give the same policy results as daily rows', () => {
  for (const data of [rows(), parse(demoCSV())]) {
    for (const options of [{}, { days: 7 }, { employee: data[0].employee }]) {
      const small = totals(analyze(data, options)), targets = [0.8, 0.9, 0.95, 0.99];
      assert.deepEqual(sweep(small, targets, { base }), sweep(data, targets, { ...options, base }));
      const trial = { threshold: 0.95, minimum: 100 };
      const a = compare(small, trial, { base }), b = compare(data, trial, { ...options, base });
      assert.equal(a.savingsChange, b.savingsChange);
      for (const side of ['added', 'removed']) assert.deepEqual(a[side].map(x => x.key), b[side].map(x => x.key));
    }
  }
});

test('next steps come from the results and never start a workload with falling quality', () => {
  const steps = actions(entries(rows()));
  assert.deepEqual(steps.map(step => step.title), ['Start with Customer FAQs', 'Hold Invoice extraction',
    'Finish checking ' + steps[2].entry.item.task, 'Review the failure in Policy questions']);
  assert.equal(steps[2].entry.proof.stage, 'Promising');
  assert.deepEqual(actions([]), []);
});

test('explains a workload with falling quality as a reason to wait', () => {
  const entry = entries(rows()).find(({ item }) => item.task === 'Invoice extraction');
  assert.match(verdict(entry), /^Wait/);
  assert.match(explain(entry, base)[1], /before you move/);
});
