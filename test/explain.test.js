const test = require('node:test');
const assert = require('node:assert/strict');
const { explain, checks, goal, caution } = require('../src/explain');
const { analyze, policy: base, verdict } = require('../src/engine');
const { detectAll } = require('../src/drift');
const { notice } = require('../src/retirements');
const { rows } = require('../src/sample');

const drift = detectAll(rows()), all = analyze(rows()).workloads;
const of = task => { const item = all.find(other => other.task === task); return explain(item, base, { change: drift.get(item.key) }); };
const item = { current: 'Large', candidate: 'Small', cost: 1000e6, candidateCost: 100e6, checked: 0, passed: 0, critical: 0 };

test('the words never say more than the engine', () => {
  // Every mix of counts and costs: "Switch" appears exactly when the engine recommends.
  for (const checked of [0, 10, 40, 60, 200, 1000]) for (const share of [1, 0.98, 0.95, 0.9, 0.7]) for (const critical of [0, 1]) for (const candidateCost of [100e6, 960e6, 1000e6]) {
    const row = { ...item, checked, passed: Math.max(0, Math.floor(checked * share) - critical), critical: Math.min(critical, checked), candidateCost };
    const words = explain(row, base), status = verdict(row);
    assert.equal(words.tone === 'go', status === 'Recommend', JSON.stringify(row) + words.decision);
    assert.equal(/^Switch/.test(words.decision), status === 'Recommend');
    assert.equal(words.more === 0, status === 'Recommend');
    if (row.critical) assert.match(words.reason, /serious mistake/);
  }
});
test('each sample workload gets one clear reason', () => {
  assert.equal(of('Refund replies').decision, 'Switch to Small, step by step');
  assert.match(of('Policy questions').reason, /^Small made 1 serious mistake in 160 checked answers\.$/);
  assert.match(of('Ticket tagging').reason, /would not be cheaper: \$9\.31 instead of \$2\.70/);
  assert.match(of('Complex debugging').reason, /^Only 81 of 120 .* The goal is at least 9 of 10, and there are enough checks to see that Medium misses it\.$/);
  assert.match(of('Invoice extraction').reason, /of the newest .* were bad/);
  assert.equal(checks(of('Meeting notes')), 'About 40, if all of them are good enough');
  assert.equal(checks(of('Campaign briefs')), 'About 10 more, if they stay as good');
  assert.equal(checks(of('Policy questions')), 'More checks would not change this');
});
test('the number of further checks is enough and not far too many', () => {
  const row = { ...item, checked: 90, passed: 86 }, { more } = explain(row, base);
  assert.equal(verdict({ ...row, checked: 90 + more, passed: Math.ceil((90 + more) * 86 / 90) }), 'Recommend');
  assert.notEqual(verdict({ ...row, checked: 90 + more - 10, passed: Math.floor((80 + more) * 86 / 90) }), 'Recommend');
});
test('a later candidate hears that it needs more', () => {
  assert.ok(explain({ ...item, penalty: 13 }, base).more > explain(item, base).more);
});
test('a model that ends is never the advice, and the text uses no statistics words', () => {
  const words = explain({ ...item, candidate: 'gpt-4.1-mini', checked: 200, passed: 200 }, base, { ending: { candidate: notice('gpt-4.1-mini', '2026-12-31') } });
  assert.match(words.decision, /^Do not switch/);
  for (const { task } of all) assert.doesNotMatch(Object.values(of(task)).join(' '), /confidence|interval|bound|evidence|statistic|sequence|threshold|p-value|significan/i);
  assert.deepEqual([0.9, 0.95, 0.8, 0.85].map(goal), ['9 of 10', '95 of 100', '8 of 10', '85 of 100']);
});
test('waiting and risk stay two honest facts', () => {
  const side = (checked, passed, more = {}) => caution({ ...item, checked, passed, ...more }, base, 30);
  const open = side(90, 86), ready = side(420, 409), none = side(0, 0);
  assert.match(open.wait, /^Large cost \$900 more in these 30 days than Small would have, by the costs in this file\. It is a missed saving only if Small turns out to be good enough\.$/);
  assert.ok(open.least <= 10 && open.most > 10);
  assert.match(open.risk, /More checks make this range smaller/);
  assert.ok(ready.most <= ready.limit, 'an approved model never shows a range over the limit');
  assert.match(none.risk, /^Nobody knows yet/);
  assert.equal(caution({ ...item, candidateCost: 1000e6 }, base, 30), null);
  assert.match(side(200, 199, { critical: 1 }).wait, /price of keeping serious mistakes out/);
  for (const { wait, risk } of [open, ready, none]) assert.doesNotMatch(wait + risk, /losing|hurry|only today|probability/i);
});
test('the range on the page is never narrower than the rule', () => {
  const { sequence } = require('../src/engine');
  for (const [checked, passed] of [[40, 40], [60, 55], [300, 293], [1000, 940]]) {
    const { low, high } = sequence(passed, checked), sides = caution({ ...item, checked, passed }, base, 1);
    assert.ok(sides.least <= (1 - high) * 100 + 1e-6 && sides.most >= (1 - low) * 100 - 1e-6);
  }
});
test('no sentence claims more than the checks show', () => {
  const at = (checked, passed, more = {}, context) => explain({ ...item, checked, passed, ...more }, base, context);
  // Under the goal, but far from proven: more checks could still show a good model.
  assert.match(at(40, 35).reason, /^35 of 40 checked answers were good enough\. That is under the goal of 9 of 10, but too close or too few to be sure\.$/);
  assert.match(checks(at(40, 35)), /^Nobody can say/);
  assert.match(at(100, 90).reason, /exactly the goal/);
  assert.match(at(10000, 9001).reason, /just above the goal/);
  assert.match(at(1, 1).reason, /^1 of 1 checked answer was good enough/);
  for (let checked = 1; checked <= 400; checked += 7) for (let bad = 0; bad <= checked; bad += Math.max(1, Math.floor(checked / 25))) {
    const words = at(checked, checked - bad), status = verdict({ ...item, checked, passed: checked - bad });
    assert.equal(/enough checks to see/.test(words.reason), status === 'Below quality target', checked + ' ' + bad);
    assert.ok(!/undefined|NaN|null/.test(Object.values(words).join(' ')));
  }
});
test('a model that ends is not simply kept', () => {
  const ending = { current: notice('gpt-4.1', '2026-12-31') }, old = { current: 'gpt-4.1' };
  const words = explain({ ...item, ...old, checked: 100, passed: 60 }, base, { ending });
  assert.match(words.decision, /^gpt-4\.1 ends, and Small is not ready to replace it$/);
  assert.match(words.reason, /14 January 2027.*Only 60 of 100/);
  assert.match(words.changes, /Test gpt-6-luna or another model in time/);
  assert.match(explain({ ...item, ...old, checked: 100, passed: 100 }, base, { ending }).decision, /^Switch to Small/);
});
test('a file without costs says so', () => {
  assert.match(explain({ ...item, cost: 0, candidateCost: 0 }, base).reason, /shows no cost/);
});

test('a hold because of recent failures says how many there are, how many are fine and what ends it', () => {
  const { analyze } = require('../src/engine'), { list, actions } = require('../src/workloads'), { detectAll } = require('../src/drift');
  const day = (n, passed) => ({ date: '2026-12-' + String(n).padStart(2, '0'), employee: 'Ana', team: 'Support', task: 'Routing', current: 'Large', candidate: 'Small', requests: 500, cost: 5e6, candidateCost: 5e5, checked: 100, passed, critical: 0 });
  const rows = Array.from({ length: 10 }, (_, i) => day(i + 1, i === 9 ? 88 : 96)), singles = require('./checked'), [found] = analyze(singles(rows)).workloads;
  assert.equal(found.reason, 'recent');
  const words = explain(found, base);
  assert.match(words.reason, /12 of the newest 100 were bad, and your goal allows 10/);
  assert.match(words.changes, /12 bad answers since 2026-12-10.*every group.*at least 100 checks meets your goal/);
  // What the text promises is what the engine does.
  assert.equal(analyze(singles([...rows.slice(0, 9), day(10, 90)])).workloads[0].status, 'Recommend');
  assert.deepEqual(actions(list(analyze(rows), base, detectAll(rows))).map(step => step.title), ['Wait with Routing']);
});

test('daily totals ask for the same checks as single lines, not for more checks', () => {
  const { parse, header } = require('../src/usage'), { analyze } = require('../src/engine');
  const [found] = analyze(parse(header + '\n2026-12-01,P,T,Triage,large,small,5000,50,5,100,100,0')).workloads, words = explain(found, base);
  assert.equal(found.status, 'Totals only');
  assert.match(words.changes, /Add checks/);
  assert.match(checks(words), /^Perhaps none/);
});
