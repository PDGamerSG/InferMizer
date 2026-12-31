// Approvals that a reviewer obtained and that must never come back.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const engine = require('../src/engine');
const judge = require('../src/judge');
const { choose } = require('../evaluation/coderoute');
const { scorecards } = require('../gateway/scorecards');
const { decisions } = require('../test/checked');
const { evidence } = require('../judge/run');
const { evaluate, demo, csv } = require('../evaluation/score');
const { parse } = require('../src/usage');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

test('a category without evidence keeps the reference model', () => {
  const choice = choose([{ category: 'a', pass: [1, 1], cost: [1, 5] }], ['a', 'empty'], [0], 1, 0.9);
  for (const rule of ['Raw rate per task', 'InferMizer']) assert.equal(choice[rule].get('empty'), 1, rule);
});

// 1,000 easy answers that match, and 1,000 hard ones of which one in ten is good.
function mixed(labelled) {
  const pair = (i, text, candidate) => ({ id: 'p' + i, date: '2026-12-01', employee: 'A', team: 'T', task: 'Mix', currentModel: 'large', candidateModel: 'small',
    messages: [{ role: 'user', content: 'Question ' + word(i) }], current: { text, costMicros: 100 }, candidate: { text: candidate, costMicros: 10 } });
  const good = i => i % 10 === 0;
  const pairs = Array.from({ length: 2000 }, (_, i) => {
    if (i < 1000) return pair(i, 'Same', 'Same');
    const score = good(i) ? 9 : 4;
    return { ...pair(i, 'A long answer', 'Other words'), review: { current: 9, candidate: score, critical: false },
      judge: { model: 'grader', rubric: 'general-1', orders: [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: score, critical: false, reason: '' })) } };
  });
  return { pairs, labels: Array.from({ length: labelled }, (_, i) => ({ id: 'p' + (1000 + i), choice: good(i) ? 'same' : 'current', critical: false })) };
}
test('easy matches do not hide hard answers that nobody has decided', () => {
  for (const labelled of [30, 100, 400]) {
    const { pairs, labels } = mixed(labelled), [row] = judge.exportRows(pairs, labels);
    assert.equal(engine.verdict(row), 'Below quality target', labelled + ' labels');
    assert.ok(Math.abs(row.passed / row.checked - 0.55) < 0.12, 'the share is close to the true 55%, not ' + row.passed + ' of ' + row.checked);
    assert.equal(row.requests, 2000, 'the cost still covers every request');
  }
});
test('a task with fixed answers only needs no labels', () => {
  const { pairs } = mixed(0), rows = judge.usageRows(judge.trusted(pairs.slice(0, 200), []));
  assert.deepEqual([rows[0].checked, rows[0].passed], [200, 200]);
});

test('a good total does not hide one person for whom the model fails', () => {
  const row = (employee, checked, passed) => ({ task: 'T', current: 'l', candidate: 's', employee, cost: 1000, candidateCost: 10, checked, passed, critical: 0 });
  const [sent] = evidence(decisions([row('A', 1000, 1000), row('B', 50, 10)]));
  assert.deepEqual([sent.checked, sent.passed, sent.hold], [1050, 1010, 'Below quality target']);
  assert.equal(engine.verdict(evidence(decisions([row('A', 1000, 980), row('B', 50, 46)]))[0]), 'Recommend', 'ordinary differences between people do not block');
});

const comparison = (i, { employee = 'A', date = '2026-12-01', good = true, price = 1 } = {}) => ({ task: 'T', employee, currentModel: 'l', candidateModel: 's', date,
  messages: [{ role: 'user', content: 'Question ' + word(i) }], current: { text: '{"a":1}', costMicros: 100 }, candidate: { text: good ? '{"a":1}' : 'no', costMicros: price } });
function gateway(list) {
  const cards = scorecards([], engine.policy);
  for (const item of list) cards.add(item);
  return { cards, card: cards.list()[0] };
}
test('the gateway sees the same person', () => {
  const { card } = gateway([...Array.from({ length: 1000 }, (_, i) => comparison(i)), ...Array.from({ length: 50 }, (_, i) => comparison(2000 + i, { employee: 'B', good: i < 10 }))]);
  assert.equal(card.status, 'Below quality target');
  assert.deepEqual(card.person, { checked: 50, passed: 10 });
});
test('the gateway keeps no name of a person', () => {
  const { cards } = gateway([comparison(1, { employee: 'Asha Verma' })]);
  assert.ok(!JSON.stringify(cards.save()).includes('Asha'));
});
test('one known price in a hundred proves no saving', () => {
  assert.equal(gateway(Array.from({ length: 100 }, (_, i) => comparison(i, { price: i ? null : 1 }))).card.status, 'Cost unknown');
  assert.equal(gateway(Array.from({ length: 100 }, (_, i) => comparison(i, { price: i % 10 ? 1 : null }))).card.status, 'Recommend');
});
test('a new month does not start the evidence of the gateway again', () => {
  const day = i => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  // 20 bad days, then 60 good ones. The old failures lie outside the 30 days of cost history.
  const { card } = gateway([...Array.from({ length: 40 }, (_, i) => comparison(i, { date: day(i % 20), good: i % 2 === 0 })), ...Array.from({ length: 60 }, (_, i) => comparison(100 + i, { date: day(20 + i) }))]);
  assert.deepEqual([card.pairs, card.failed], [100, 20]);
  assert.equal(card.status, 'More samples needed');
  assert.equal(engine.verdict({ cost: 2, candidateCost: 1, checked: 60, passed: 60, critical: 0 }), 'Recommend', 'the last 30 days alone would have been enough');
});
test('a recent drop counts, even after a long good time', () => {
  const day = i => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const { card } = gateway([...Array.from({ length: 2000 }, (_, i) => comparison(i, { date: day(0) })), ...Array.from({ length: 60 }, (_, i) => comparison(5000 + i, { date: day(40 + i % 30), good: i % 2 === 0 }))]);
  assert.equal(card.status, 'Below quality target');
});
test('cards saved before this change keep their counts', () => {
  const old = { task: 'T', current: 'l', candidate: 's', targets: 'l\ns', repeated: 0, seen: [], days: { '2026-12-01': { pairs: 50, passed: 49, failed: 1, unscored: 0, cost: 5000, candidateCost: 50, priced: 50 } } };
  assert.deepEqual([scorecards([old], engine.policy).list()[0].pairs, scorecards([old], engine.policy).list()[0].status], [50, 'More samples needed']);
});

const day = (date, checked, passed, critical = 0) => ({ date, employee: 'A', team: 'T', task: 'x', current: 'l', candidate: 's', requests: 100, cost: 1000, candidateCost: 10, checked, passed, critical });
test('a shorter period shows less spend and never other evidence', () => {
  const rows = [day('2026-12-01', 100, 99, 1), day('2026-12-08', 100, 60), day('2026-12-20', 100, 100)];
  const all = engine.analyze(rows).workloads[0], week = engine.analyze(rows, { days: 7 }).workloads[0];
  assert.equal(week.cost, 1000);
  assert.deepEqual([week.checked, week.passed, week.critical, week.status, week.bound], [all.checked, all.passed, all.critical, 'Critical failure', all.bound]);
  assert.equal(engine.analyze(rows.map(row => ({ ...row, critical: 0 })), { days: 7 }).recommendations.length, 0);
});

test('every example in the documents is what the rule says', async () => {
  const read = name => readFileSync(require.resolve('../' + name), 'utf8'), bound = (passed, total) => (engine.lowerBound(passed, total) * 100).toFixed(1) + '%';
  assert.ok(read('docs/market.md').includes('95 passes in 100 checks support a pass rate of at least ' + bound(95, 100)));
  assert.ok(read('docs/market.md').includes('99 of 100 clear the threshold at ' + bound(99, 100)));
  const work = new Map(engine.analyze(await demoUsage()).workloads.map(item => [item.task, item])), guide = read('evaluation/README.md');
  assert.ok(guide.includes('Ticket routing passes ' + work.get('Ticket routing').passed + ' checks and qualifies for $' + (work.get('Ticket routing').savings / 1e6).toFixed(2)));
  const invoices = work.get('Invoice extraction');
  assert.ok(guide.includes('Invoice extraction passes ' + invoices.passed + ', which supports only ' + bound(invoices.passed, invoices.checked) + ', so it is withheld and needs more samples'));
  assert.equal(invoices.status, 'More samples needed');
  assert.equal(work.get('Account changes').status, 'Critical failure');
});

async function demoUsage() {
  const records = [], rows = await evaluate(demo(), records);
  const usage = require('../src/usage');
  return usage.addChecks(usage.parse(csv(rows)), require('../src/checks').file(records)).rows;
}
