'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const start = require('../src/start');
const judge = require('../src/judge');
const usage = require('../src/usage');
const engine = require('../src/engine');
const checks = require('../src/checks');

const date = '2026-12-20';
const fields = { task: 'Triage', current: 'Large', candidate: 'Small', requests: 2000, cost: 40, candidateCost: 5 };
const csv = start.typed(fields, date), rows = usage.parse(csv), [item] = start.tasks(rows);
const head = 'request,current_answer,smaller_answer';
const word = i => i.toString(26).replace(/\d/g, d => 'qrstuvwxyz'[d]);
const sheet = n => head + '\n' + Array.from({ length: n }, (_, i) => 'Route ' + word(i) + ',Desk,Inbox').join('\n');
const pairs = n => start.answers(sheet(n), item, date);
const label = pair => ({ id: pair.id, hash: judge.answerHash(pair), choice: 'same', critical: false });

// Measured alone, a click takes under 100 ms. The limit here is wider, because the whole suite runs in parallel.
const slow = 1000;

test('a click with 2000 open answers stays fast', t => {
  const list = pairs(2000), first = start.progress(list, []).next;
  const before = performance.now(), labels = [label(first)];
  const result = start.decide(rows, item, list, labels);
  start.rejected(list, labels);
  const ms = performance.now() - before;
  t.diagnostic(ms.toFixed(2) + ' ms');
  assert.equal(result.left, 1999);
  assert.ok(ms < slow, ms + ' ms');
});

test('edited saves cannot discard a warning, move the reading order or erase a try', () => {
  const list = start.order(pairs(50)), labels = list.map(label);
  labels[45].critical = true;
  const saved = start.save({ csv, item, pairs: list, labels, kept: 3, earlier: [{ candidate: 'Other', since: date }] });
  for (const change of [
    s => { s.pairs[45].candidate.text = 'Fixed'; },
    s => { s.labels[45].critical = 'true'; },
    s => { s.pairs[45].batch = 2; },
    s => { s.earlier = []; },
    s => { s.labels.splice(45, 1); },
    s => { s.labels.length = 40; },
    s => { s.pairs.pop(); s.labels.pop(); }
  ]) {
    const state = JSON.parse(saved);
    change(state);
    assert.throws(() => start.open(JSON.stringify(state)), /changed|label|incomplete/i);
  }
  assert.equal(start.open(saved).kept, 3);
});

test('older saves must have matching labels in reading order', () => {
  const list = start.order(pairs(50)), labels = list.map(label);
  const legacy = { type: 'infermizer-first-decision', v: 1, csv, ...fields, pairs: list, labels };
  assert.equal(start.open(JSON.stringify(legacy)).labels.length, 50);
  labels[45].critical = true;
  labels.splice(40, 1);
  assert.throws(() => start.open(JSON.stringify(legacy)), /order|label/i);
  list[45].candidate.text = 'Fixed';
  assert.throws(() => start.open(JSON.stringify(legacy)), /label/i);
});

test('an invented example stays marked after saving', () => {
  const list = pairs(1);
  assert.equal(start.open(start.save({ csv, item, pairs: list, labels: [], example: true })).example, true);
});

const lines = list => list.map(one => JSON.stringify(one)).join('\n');
const gateway = list => list.map((pair, i) => ({ ...pair, id: 'job-' + i }));

test('a gap cannot hide a known failure or a serious mistake', () => {
  const list = start.order(pairs(60)), labels = list.slice(0, 45).map(label);
  const warning = { ...label(list.at(-1)), critical: true };
  const found = start.decide(rows, item, list, [...labels, warning]);
  assert.equal(found.item.status, 'Critical failure');
  assert.equal(checks.decide(checks.parse(found.file))[0].critical, 1);
  const broken = gateway(pairs(30)).map(pair => ({ ...pair, batch: 2, candidate: { error: 'failed' } }));
  const result = start.decide(rows, item, [...list, ...broken], labels);
  assert.notEqual(result.item.status, 'Recommend');
  assert.equal(result.settled, 30);
});

test('a gateway warning survives import, renewal and reopening', () => {
  const list = gateway(pairs(50));
  list[0].review = { critical: true };
  const imported = start.answers(lines(list), item, date);
  const kept = start.renew(imported, [], imported.slice(1));
  const back = start.open(start.save({ csv, item, pairs: kept.pairs, labels: [] }));
  assert.equal(start.decide(rows, item, back.pairs, []).item.status, 'Critical failure');
});

test('renew refuses a changed gateway answer under an existing id', () => {
  const list = gateway(pairs(2)), changed = structuredClone(list);
  changed[0].candidate.text = 'Different';
  assert.throws(() => start.renew(list, list.map(label), changed), /changed|different/i);
});

test('dropping the answer on screen cannot skip it in the reading order', () => {
  const list = start.order(pairs(50)), labels = list.slice(0, 39).map(label);
  const next = start.renew(list, labels, list.filter(pair => pair !== list[39]));
  assert.equal(start.progress(next.pairs, labels).next.id, list[39].id);
});

test('a blank answer cannot pass as good enough', () => {
  const list = start.answers(head + '\nRoute,Billing,', item, date);
  assert.equal(start.decide(rows, item, list, list.map(label)).item.passed, 0);
});

test('a new warning for a previously labelled pair still blocks', () => {
  const list = gateway(pairs(45)), labels = start.order(list).map(label);
  const update = list.map(pair => ({ ...pair }));
  update[0].review = { critical: true };
  const renewed = start.renew(list, labels, update);
  assert.equal(start.decide(rows, item, renewed.pairs, labels).item.status, 'Critical failure');
});

function fromUsage(lines, n = 80) {
  const rows = usage.parse(usage.header + ',compared,version\n' + lines.join('\n'));
  const item = start.tasks(rows).find(one => one.candidate === 'Small');
  const list = start.answers(sheet(n).replace(head, head + ',person').replaceAll(',Inbox', ',Inbox,Ana'), item, date);
  return start.decide(rows, item, list, list.map(label));
}
const daily = (person, counts = '0,0,0', model = 'Small', version = '', compared = 1) =>
  '2026-12-01,' + person + ',Team,Triage,Large,' + model + ',1000,10,1,' + counts + ',' + compared + ',' + version;

test('usage alone can veto the whole task for a person without pairs', () => {
  for (const counts of ['100,20,0', '100,89,0', '10,0,0']) {
    const result = fromUsage([daily('Ana'), daily('Ben', counts)]);
    assert.notEqual(result.item.status, 'Recommend', counts);
    assert.notEqual(engine.verdict(result.item), 'Recommend', 'the explanation must agree');
  }
  assert.equal(fromUsage([daily('Ana'), daily('Ben', '50,49,1')]).item.status, 'Critical failure');
});

test('every person contributes trials and planned comparisons to one task', () => {
  const result = fromUsage([daily('Ana'), daily('Ben', '50,20,0', 'Other'), daily('Kim', '20,18,0', 'Third')], 45);
  assert.equal(result.item.compared, 3);
  assert.equal(result.item.status, 'More samples needed');
  assert.equal(fromUsage([daily('Ana'), daily('Ben', '0,0,0', 'Small', '', 10)], 45).item.status, 'More samples needed');
});

test('the second try is later even with answers from the same day or an older table', () => {
  const list = pairs(50);
  for (const since of [date, '2026-12-25']) {
    const result = start.decide(rows, item, list, list.map(label), undefined, [{ candidate: 'First', since }]);
    assert.equal(result.item.status, 'More samples needed');
    assert.equal(checks.decide(checks.parse(result.file))[0].status, 'More samples needed');
  }
});

test('unread records still identify the latest version and other trials', () => {
  const list = gateway(pairs(80));
  for (const pair of list) pair.candidate.version = 'old';
  const more = { ...list[0], id: 'new', batch: 2, date: '2026-12-21', candidate: { ...list[0].candidate, version: 'new' } };
  assert.notEqual(start.decide(rows, item, [...list, more], list.map(label)).item.status, 'Recommend');
  const trials = gateway(pairs(45));
  const last = { ...trials[0], id: 'last', batch: 2, tested: [{ candidate: 'Other', since: '2026-01-01' }] };
  assert.notEqual(start.decide(rows, item, [...trials, last], trials.map(label)).item.status, 'Recommend');
});

test('a tie must clear the usage comparison count for both versions', () => {
  const rows = usage.parse(usage.header + ',compared,version\n' + daily('Ana', '0,0,0', 'Small', '', 100));
  const [item] = start.tasks(rows), list = gateway(start.answers(sheet(120), item, date));
  list.forEach((pair, i) => { pair.candidate.version = i < 60 ? 'A' : 'B'; });
  assert.equal(start.decide(rows, item, list, list.map(label)).item.status, 'More samples needed');
});

test('measured gateway costs cannot be replaced by a cheaper estimate', () => {
  const list = gateway(pairs(80));
  for (const pair of list) pair.candidate.costMicros = pair.current.costMicros * 2;
  const result = start.decide(rows, item, list, list.map(label));
  assert.equal(result.item.status, judge.assess(list, list.map(label)).decisions[0].status);
});

const page = require('./start-page');
const equal = n => sheet(n).replaceAll(',Inbox', ',Desk');

test('a rule-only trial counts even after visiting a different task', async () => {
  const { enter, open, get } = page();
  await enter(fields);
  await open('answers', equal(50));
  assert.match(get('decision').text, /Switch/);
  await enter({ ...fields, task: 'Other' });
  await enter({ ...fields, candidate: 'Second' });
  await open('answers', equal(50));
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('returning to the first candidate after saving keeps its serious mistake', async () => {
  const { enter, open, get, saved, choose } = page();
  await enter(fields);
  await open('answers', sheet(2));
  get('seriousA').checked = get('seriousB').checked = true;
  choose('same');
  await enter({ ...fields, candidate: 'Second' });
  await open('answers', equal(50));
  get('save').events.click();
  const back = page();
  await back.open('saved', saved.at(-1));
  await back.enter(fields);
  assert.match(back.get('decision').text, /serious mistake/);
});

test('changing prices cannot remove a critical failure from usage', async () => {
  const { enter, open, get } = page();
  await open('usage', usage.header + ',compared,version\n' + daily('Ana', '10,9,1'));
  await open('answers', equal(50));
  assert.match(get('decision').text, /serious mistake/);
  await enter(fields);
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('a file read that fails late cannot undo a click', async () => {
  const { enter, open, get, choose } = page();
  await enter(fields);
  await open('answers', sheet(2));
  const reading = open('answers', 'bad file');
  get('seriousA').checked = get('seriousB').checked = true;
  choose('same');
  await reading;
  await enter(fields);
  assert.equal(get('decision').hidden, false);
  assert.match(get('decision').text, /serious mistake/);
});

test('the page handles a click with 2000 open answers quickly', async t => {
  const { enter, open, get, choose } = page();
  await enter(fields);
  await open('answers', sheet(2000));
  const before = performance.now();
  choose('same');
  const ms = performance.now() - before;
  t.diagnostic('Page click ' + ms.toFixed(2) + ' ms');
  assert.match(get('count').textContent, /1 read, 1999 left/);
  assert.ok(ms < slow, ms + ' ms');
});

test('a saved file can exceed the size of the original table', async () => {
  const { get, enter, open, choose, saved } = page();
  await enter(fields);
  await open('answers', sheet(2));
  choose('same');
  get('save').events.click();
  const back = page();
  await back.get('saved').events.change({ target: { files: [{ size: start.limit + 1, text: async () => saved.at(-1) }] } });
  assert.equal(back.get('count').textContent, '1 read, 1 left');
});

test('opening a different saved file warns before replacing current labels', async () => {
  const { get, enter, open, choose } = page();
  await enter(fields);
  await open('answers', sheet(2));
  choose('same');
  await open('saved', start.save({ item, csv, pairs: pairs(3), labels: [] }));
  assert.equal(get('count').textContent, '1 read, 1 left');
  assert.match(get('costProblem').textContent, /save|replace/i);
});

test('spreadsheet headers ignore quoted separators and leading empty lines', () => {
  for (const sep of [';', '\t', ',']) {
    const header = ['"Notes, costs, dates, etc."', 'Smaller Answer', 'Request', 'Current Answer', 'Extra'].join(sep);
    const line = ['memo', '"Sales\nteam"', '"He said ""Hi"""', '"Desk; A"', 'extra'].join(sep);
    for (const prefix of ['\uFEFF\r\n', '\uFEFFsep=' + sep + '\r\n']) {
      const [one] = start.answers(prefix + header + '\r\n\r\n' + line + '\r\n', item, date);
      assert.deepEqual([one.current.text, one.candidate.text, one.messages[0].content], ['Desk; A', 'Sales\nteam', 'He said "Hi"']);
    }
  }
  assert.equal(start.answers(sheet(5000).replaceAll('\n', '\r'), item, date).length, 5000);
});

test('misaligned cells cannot silently replace the smaller answer', () => {
  for (const text of [head + ',candidate\nWhere,Desk,Wrong,Desk', head + '\nWhere,Desk,Desk,Wrong',
    head + '\nWhere,"Desk"x,Deskx', head + '\nWhere,Desk']) {
    assert.throws(() => start.answers(text, item, date), /column|quote|row/i);
  }
  assert.equal(start.answers(head + ',notes\nWhere,Desk,Inbox,Some notes', item, date)[0].candidate.text, 'Inbox');
});

test('a comma in the wrong place must not multiply a price by a thousand', () => {
  for (const cost of [',250', '2.50,000', '1234,567']) assert.throws(() => start.typed({ ...fields, cost }, date), /cost/);
  assert.equal(start.tasks(usage.parse(start.typed({ ...fields, cost: '$1,234.50' }, date)))[0].cost, 1234500000);
});

test('the shortest run must pay for retries and clear recent failures', () => {
  const row = { cost: 100000, candidateCost: 99000, checked: 39, passed: 38 };
  const more = engine.fewest(row, engine.policy);
  const after = n => engine.verdict({ ...row, checked: row.checked + n, passed: row.passed + n });
  assert.equal(after(more), 'Recommend');
  assert.notEqual(after(more - 1), 'Recommend');
  const fall = { checked: 99, passed: 79, date };
  const held = { ...row, checked: 100, passed: 99, candidateCost: 100, checkDays: [fall] };
  assert.equal(engine.fewest(held, engine.policy), 101);
});

test('the page does not promise that repeated questions will be enough', () => {
  const list = start.answers(head + '\n' + Array.from({ length: 60 }, (_, i) => 'Order ' + i + ',Desk,Inbox').join('\n'), item, date);
  const read = start.order(list).slice(0, 39).map(label);
  const result = start.decide(rows, item, list, read);
  assert.equal(result.item.checked, 1);
  assert.equal(result.shortest, null);
});

test('no streak can settle a disagreement with daily totals', () => {
  const result = fromUsage([daily('Ana', '100,89,0')], 39);
  assert.equal(result.shortest, null);
});

test('a late click in a 2000-answer table still stays fast', async t => {
  const list = pairs(2000), labels = start.order(list).slice(0, -1).map(label);
  const { open, get, choose } = page();
  await open('saved', start.save({ csv, item, pairs: list, labels }));
  const before = performance.now();
  choose('same');
  const ms = performance.now() - before;
  t.diagnostic('Last page click ' + ms.toFixed(2) + ' ms');
  assert.match(get('count').textContent, /2000 read, 0 left/);
  assert.ok(ms < slow, ms + ' ms');
});

test('the exported checks match a fresh judge decision after undo and relabelling', async () => {
  const { enter, open, get, saved, choose } = page();
  await enter(fields);
  await open('answers', sheet(50));
  for (let i = 0; i < 45; i++) choose('same');
  get('undo').events.click();
  get('seriousA').checked = get('seriousB').checked = true;
  choose('same');
  get('save').events.click();
  const back = start.open(saved.at(-1));
  const find = item => item?.children?.reduce((found, child) => found ?? (child?.text === 'Download the checks file' ? child : find(child)), undefined);
  find(get('next')).events.click();
  const actual = checks.decide(checks.parse(saved.at(-1)))[0];
  const expected = judge.assess(start.order(back.pairs).slice(0, 45), back.labels).decisions[0];
  assert.deepEqual(actual, expected);
});

test('renew keeps evidence of other candidates added to the gateway file', () => {
  const list = gateway(pairs(45)), labels = start.order(list).map(label);
  const other = { ...list[0], id: 'earlier', candidateModel: 'Other', date: '2026-01-01' };
  const updated = start.answers(lines([...list, other]), item, date);
  const renewed = start.renew(list, labels, updated);
  assert.equal(start.decide(rows, item, renewed.pairs, labels).item.status, 'More samples needed');
});

test('a warning on an empty gateway pair still counts and appears in the report', () => {
  const [blank] = gateway(pairs(1));
  Object.assign(blank, { current: {}, candidate: {}, review: { critical: true } });
  const imported = start.answers(lines([blank]), item, date);
  assert.equal(start.decide(rows, item, imported, []).item.status, 'Critical failure');
  assert.equal(start.rejected(imported, [])[0].serious, true);
});

test('usage warnings appear before the first label and give the right count', async () => {
  const { open, get, choose } = page();
  await open('usage', usage.header + ',compared,version\n' + daily('Ana', '100,97,3'));
  assert.equal(get('decision').hidden, false);
  assert.match(get('decision').text, /3 serious mistakes/);
  await open('answers', sheet(2));
  choose('same');
  assert.doesNotMatch(get('decision').text, /3 serious mistakes in 1 checked answer/);
});

test('a later table cannot hide a newer version behind a gap', () => {
  const list = gateway(pairs(80)), labels = start.order(list).map(label);
  const next = gateway(pairs(3)).map((pair, i) => ({ ...pair, id: 'next-' + i, batch: 2 }));
  const newest = { ...next[0], id: 'newest', batch: 3, date: '2026-12-21', candidate: { ...next[0].candidate, version: 'new' } };
  const renewed = start.renew([...list, ...next, newest], labels, list);
  assert.notEqual(start.decide(rows, item, renewed.pairs, labels).item.status, 'Recommend');
});

test('new gateway prices cannot silently leave a stale approval', () => {
  const list = gateway(pairs(50)), labels = list.map(label);
  const changed = list.map(pair => ({ ...pair, candidate: { ...pair.candidate, costMicros: pair.current.costMicros * 2 } }));
  const next = start.renew(list, labels, changed);
  assert.equal(start.decide(rows, item, next.pairs, labels).item.status, 'No savings');
});

test('opening a table early does not reserve the first try', async () => {
  const { enter, open, get, choose } = page();
  await enter(fields);
  await open('answers', sheet(50));
  await enter({ ...fields, candidate: 'Other' });
  await open('answers', equal(50));
  await enter(fields);
  for (let i = 0; i < 50; i++) choose('same');
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('usage still blocks if the price changes before answers were opened', async () => {
  const { open, enter, get } = page();
  await open('usage', usage.header + ',compared,version\n' + daily('Ana', '100,97,3'));
  await enter(fields);
  await open('answers', equal(50));
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('versions tried on the first model still count on the next one', async () => {
  const { enter, open, get, saved } = page();
  await enter(fields);
  const versions = gateway(pairs(4));
  versions.forEach((pair, i) => { pair.candidate = { ...pair.current, version: i < 2 ? 'old' : 'new' }; });
  await open('answers', lines(versions));
  await enter({ ...fields, candidate: 'Other' });
  await open('answers', equal(60));
  get('save').events.click();
  const back = start.open(saved.at(-1));
  const result = start.decide(back.rows, back.item, back.pairs, back.labels, undefined, back.earlier);
  assert.equal(result.item.compared, 3);
});
