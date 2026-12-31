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

const { caution, costs } = require('../src/explain');
const { markdown } = require('../src/report');
const { analyze } = require('../src/engine');

test('the panel names the assumption and keeps the decision visible', () => {
  const sides = caution(workload(), {}, 1);
  assert.match(sides.breakEven, /\$0\.0018 per request.*4 of 100.*less than \$0\.045\./);
  assert.match(sides.breakEven, /highest.*\$0\.0151/i);
  assert.match(sides.assumption, /usage file.*current model.*extra/i);
  assert.match(sides.reminder, /decision above still counts/);
  assert.equal(caution(workload({ checked: 1000, passed: 960 }), {}, 1).reminder, '');
  const perfect = caution(workload({ passed: 100 }), {}, 1);
  assert.equal(perfect.breakEven.match(/less than/g).length, 1);
  assert.doesNotMatch(perfect.breakEven, /Infinity|NaN/);
  for (const changes of [{ critical: 1 }, { otherCritical: 1 }, { unmatched: 1 }]) {
    const blocked = caution(workload(changes), {}, 1);
    assert.match(blocked.risk, /serious mistake has no price/i);
    assert.ok(!blocked.breakEven);
  }
  assert.ok(!caution(workload({ checked: 0, passed: 0 }), {}, 1).breakEven);
});

test('the cost result explains ties, uncertain cases, zero and very small amounts', () => {
  const item = workload();
  assert.match(costs(item, '.045').text, /does not pay.*40 extra bad answers per 1,000/);
  assert.match(costs(item, '.02').text, /depends.*current model/);
  assert.match(costs(item, '0').text, /pays.*cannot use up/i);
  assert.doesNotMatch(costs(workload({ passed: 100 }), '1').text, /measured share/i);
  const tiny = workload({ cost: 1, candidateCost: 0 });
  assert.match(caution(tiny, {}, 1).breakEven, /\$0\.000000001 per request/);
  assert.doesNotMatch(costs(tiny, '0.000001').text, /\$0\.00\b/);
  assert.doesNotMatch(costs(item, '1000000000.123456').text, /\b0 extra|Infinity|NaN/);
});

test('only an entered, valid price adds the same estimate to the report', () => {
  const rows = [{ ...row, date: '2026-12-01', employee: 'Ana', team: 'Support', task: 'Routing' }];
  const [item] = analyze(rows).workloads;
  const report = badAnswerCost => markdown(rows, item.key, { badAnswerCost });
  const original = report();
  assert.doesNotMatch(original, /per bad answer|extra bad answers/);
  assert.equal(report('abc'), original);
  assert.equal(report(''), original);
  const priced = report('.02');
  assert.ok(priced.includes(costs(item, '.02').text));
  assert.match(priced, /\$0\.02 per bad answer.*\$1\.80.*\$0\.80.*\$2\.38/);
  assert.match(priced, /decision above still counts/);
  assert.match(report('0'), /\$0\.00 per bad answer/);
  assert.equal(priced.match(/^\*\*Decision:.*$/m)[0], original.match(/^\*\*Decision:.*$/m)[0]);
});

test('the field stays with its task, updates in place and supplies the current report', async () => {
  const { readFileSync } = require('node:fs'), { join } = require('node:path');
  const read = name => readFileSync(join(__dirname, '..', name), 'utf8');
  const html = read('app.html');
  assert.ok(html.indexOf('src/worth.js') > 0 && html.indexOf('src/worth.js') < html.indexOf('src/explain.js'));
  const make = (tag, props, ...children) => ({ tag, ...props, children, style: {}, setAttribute(key, value) { this[key] = value; } });
  let copied;
  const details = require('node:vm').runInNewContext(read('src/details.js') + '\nInferDetails', {
    InferUI: { ...require('../src/ui'), make }, InferWorkloads: require('../src/workloads'),
    InferEngine: require('../src/engine'), InferExplain: require('../src/explain'), InferReport: { markdown },
    InferCharts: { evidence: () => null }, InferSwitch: { view: () => null },
    navigator: { clipboard: { writeText(text) { copied = text; } } }
  });
  const rows = [{ ...row, date: '2026-12-01', employee: 'Ana', team: 'Support', task: 'Routing' }];
  function open(changes = {}, options = { limits: {} }) {
    const data = [{ ...rows[0], ...changes }], [item] = analyze(data, options).workloads;
    const entry = { item, change: item.change, proof: require('../src/policy').evidence(item, options.limits), ending: item.ending };
    const nodes = details.view(entry, { rows: data, days: 1, options });
    const all = nodes => nodes.flatMap(node => node?.children ? [node, ...all(node.children)] : []);
    const tree = all(nodes);
    return { field: tree.find(n => n.tag === 'input'), label: tree.find(n => n.tag === 'label'),
      live: tree.find(n => n['aria-live'] === 'polite'), copy: tree.find(n => n.children.includes('Copy report')).onclick };
  }
  const { field, label, live, copy } = open();
  assert.equal(label.for, field.id);
  assert.equal(field.value, '');
  const type = value => { field.value = value; field.oninput(); };
  type('.02');
  assert.match(live.textContent, /\$0\.02 per bad answer/);
  await copy();
  assert.ok(copied.includes(live.textContent));
  assert.equal(open({ task: 'Other' }).field.value, '');
  assert.equal(open({ employee: 'Bo' }).field.value, '.02');
  assert.equal(open({}, { limits: { threshold: .95 }, days: 7 }).field.value, '.02');
  assert.equal(open({ critical: 1 }).field, undefined);
  assert.equal(open({ checked: 0, passed: 0 }).field, undefined);
  type('-1');
  assert.equal(String(field['aria-invalid']), 'true');
  assert.doesNotMatch(live.textContent, /per bad answer/);
  await copy();
  assert.doesNotMatch(copied, /per bad answer/);
  type('');
  assert.equal(open().field.value, '');
});

test('small prices and savings still read as money throughout the report', () => {
  const rows = [{ ...row, date: '2026-12-01', employee: 'Ana', team: 'Support', task: 'Routing',
    requests: 100000, checked: 1000, passed: 960, cost: 2, candidateCost: 1 }];
  const [item] = analyze(rows).workloads;
  const text = markdown(rows, item.key, { badAnswerCost: '0.000001' });
  // Totals alone still count zero savings. The cost rows all have positive amounts.
  assert.match(text, /Totals only.*\$0\.00\./);
  assert.doesNotMatch(text, /^\| Cost .*\$0\.00\b/m);
  assert.match(text, /\$0\.000001 per bad answer/);
  assert.match(costs(workload({ cost: 9000, candidateCost: 1000 }), '.00015').text, /\$0\.008 .*\$0\.006 /);
});

test('a rejected price cannot leak into a report, even for another workload of the same task', () => {
  for (const change of [{ critical: 1 }, { checked: 0, passed: 0 }, { candidateCost: row.cost }]) {
    const rows = [{ ...row, date: '2026-12-01', employee: 'Ana', team: 'Support', task: 'Routing', ...change }];
    const [item] = analyze(rows).workloads;
    assert.equal(markdown(rows, item.key, { badAnswerCost: '1' }), markdown(rows, item.key));
  }
});
