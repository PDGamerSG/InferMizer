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
  assert.match(of('Complex debugging').reason, /^Only 81 of 120 .* The goal is at least 9 of 10\.$/);
  assert.match(of('Invoice extraction').reason, /newest answers were worse/);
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
  assert.match(open.wait, /^Large cost \$900 more in these 30 days than Small would have\. It is a missed saving only if Small turns out to be good enough\.$/);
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
