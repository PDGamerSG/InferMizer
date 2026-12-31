'use strict';

// The guided page: a person without a judge or a gateway reaches a decision. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const start = require('../src/start');
const judge = require('../src/judge');
const usage = require('../src/usage');
const checks = require('../src/checks');
const engine = require('../src/engine');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), today = '2026-12-20';
const fields = { task: 'Refund replies', current: 'Large', candidate: 'Small', requests: '2,000', cost: '$40', candidateCost: '5' }, typed = () => usage.parse(start.typed(fields, today));
const sheet = (n, more = () => '') => 'request,current_answer,smaller_answer,person\n' + Array.from({ length: n }, (_, i) => `"Refund ${word(i)}, please","Yes, ""${word(i)}"" is done","Done:\n${word(i)}",${more(i)}`).join('\n');
const label = (pair, choice = 'same', critical = false) => ({ id: pair.id, hash: judge.answerHash(pair), choice, critical });
const read = (pairs, n, bad = () => false) => start.order(pairs).slice(0, n).map((pair, i) => label(pair, bad(i) ? 'current' : 'same'));

test('a typed task and a spreadsheet are enough for a decision', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(80), item, today);
  assert.deepEqual([item.cost, item.candidateCost, item.requests, item.people], [40e6, 5e6, 2000, ['All people']]);
  assert.equal(pairs[0].candidate.text, 'Done:\n' + word(0));
  const nothing = start.decide(rows, item, pairs, []);
  assert.deepEqual([nothing.item.checked, nothing.read, nothing.left, nothing.item.status, nothing.file], [0, 0, 80, 'More samples needed', undefined]);
  const few = start.decide(rows, item, pairs, read(pairs, 30));
  assert.equal(few.item.status, 'More samples needed');
  const enough = start.decide(rows, item, pairs, read(pairs, 30 + few.shortest));
  assert.equal(enough.item.status, 'Recommend', few.shortest + ' more');
  assert.equal(enough.item.savings, 35e6);
  assert.equal(start.decide(rows, item, pairs, read(pairs, 29 + few.shortest)).item.status, 'More samples needed', 'the number is exact');
  assert.equal(start.decide(rows, item, pairs, read(pairs, 80, i => i % 3 === 0)).item.status, 'Below quality target');
});

test('unread answers neither help nor hurt, and only the fixed order counts', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(80), item, today), list = start.order(pairs);
  // Somebody who opens a labels file from elsewhere cannot pick the good ones: the count stops at the first gap.
  const chosen = list.slice(1).map(pair => label(pair));
  assert.equal(start.progress(pairs, chosen).read, 0);
  assert.equal(start.decide(rows, item, pairs, chosen).item.checked, 0);
  assert.deepEqual(start.order([...pairs].reverse()).map(pair => pair.id), list.map(pair => pair.id), 'the order of the file does not matter');
});

test('equal answers pass without a reader, and an empty answer fails', () => {
  const rows = typed(), [item] = start.tasks(rows);
  const pairs = start.answers('request,current_answer,smaller_answer\nQueue for a refund?,Billing,billing\nQueue for a parcel?,Shipping,Shipping\n', item, today);
  const all = start.decide(rows, item, pairs, []);
  assert.deepEqual([all.item.checked, all.item.passed, all.settled, all.next], [2, 2, 2, undefined]);
  const empty = start.answers('request,current_answer,smaller_answer\nQueue?,Billing,\n', item, today);
  const found = start.decide(rows, item, empty, start.progress(empty, []).next ? [label(empty[0], 'current')] : []);
  assert.deepEqual([found.item.checked, found.item.passed], [1, 0]);
});

test('one serious mistake stops the switch, whatever else is right', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(80), item, today), labels = read(pairs, 80);
  labels[3].critical = true;
  assert.equal(start.decide(rows, item, pairs, labels).item.status, 'Critical failure');
});

test('what the usage file knows still counts', () => {
  const line = (date, person, candidate, counts) => `\n${date},${person},Support,Triage,Large,${candidate},1000,10,1,${counts}`;
  const run = text => { const rows = usage.parse(usage.header + ',compared,version' + text), item = start.tasks(rows).find(found => found.candidate === 'Small'), pairs = start.answers(sheet(60, () => 'Ana'), item, today); return start.decide(rows, item, pairs, read(pairs, 60)).item; };
  assert.equal(run(line('2026-12-01', 'Ana', 'Small', '0,0,0,1,')).status, 'Recommend');
  assert.equal(run(line('2026-12-01', 'Ana', 'Small', '0,0,0,1,') + line('2026-12-01', 'Ben', 'Small', '50,49,1,1,')).status, 'Critical failure', 'another person');
  assert.equal(run(line('2026-12-19', 'Ana', 'Small', '0,0,0,1,') + ['01', '02', '03', '04', '05'].map((d, i) => line('2026-12-' + d, 'Ana', 'Other' + i, '50,40,0,1,')).join('')).status, 'More samples needed', 'five candidates before');
  assert.equal(run(line('2026-12-01', 'Ana', 'Small', '200,100,0,1,')).status !== 'Recommend', true, 'totals that prove a miss');
});

test('one person for whom the model fails stops the task', () => {
  const rows = usage.parse(usage.header + ['Ana', 'Ben'].map(name => `\n2026-12-01,${name},Support,Triage,Large,Small,1000,10,1,0,0,0`).join('')), [item] = start.tasks(rows);
  const pairs = start.answers(sheet(300, i => i % 10 ? 'Ana' : 'Ben'), item, today);
  const labels = start.order(pairs).map(pair => label(pair, pair.employee === 'Ben' ? 'current' : 'same'));
  assert.equal(start.decide(rows, item, pairs, labels).item.status, 'Below quality target');
});

test('the checks file opens in the workspace with the same price', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(80), item, today), { file } = start.decide(rows, item, pairs, read(pairs, 80));
  assert.equal(checks.decide(checks.parse(file))[0].status, 'Recommend');
  const [row] = engine.analyze(usage.addChecks(rows, file).rows).workloads;
  assert.equal(row.status, 'Recommend');
  assert.ok(Math.abs(row.candidateCost - 5e6) < 5e4, row.candidateCost);
});

test('a file with a problem says which line and what to do', () => {
  const rows = usage.parse(usage.header + ['Ana', 'Ben'].map(name => `\n2026-12-01,${name},Support,Triage,Large,Small,1000,10,1,0,0,0`).join('')), [item] = start.tasks(rows);
  const open = text => () => start.answers(text, item, today), head = 'request,current_answer,smaller_answer';
  assert.throws(open('a,b\n1,2'), /columns request, current_answer and smaller_answer/);
  assert.throws(open(head + '\nHi,Yes,Yes'), /Row 2: add a column person.*Ana, Ben/);
  assert.throws(open(head + ',person\nHi,Yes,Yes,Cleo'), /"Cleo" does not do this task.*Ana, Ben/);
  assert.throws(open(head + ',person\nHi,,Yes,Ana'), /Row 2: the answer of Large is empty/);
  assert.throws(open(head + ',person,date\nHi,Yes,Yes,Ana,31.12.2026'), /2026-12-31/);
  assert.throws(open(head + '\n"Hi,Yes,Yes'), /quote/);
  assert.throws(open(head), /no answers/);
  assert.throws(open('{"id":"1","date":"2026-12-01","employee":"Ana","team":"S","task":"Other","currentModel":"Large","candidateModel":"Small","current":{},"candidate":{}}'), /no answers for Triage/);
  assert.equal(start.answers('Request;Current answer;Smaller answer;Person\nHi;Yes, now;Yes;Ana', item, today)[0].current.text, 'Yes, now', 'semicolons');
});

test('typed numbers say which field is wrong', () => {
  for (const [change, field, text] of [[{ task: ' ' }, 'task', /Enter the task/], [{ candidate: 'Large' }, 'candidate', /two different/], [{ requests: '0' }, 'requests', /whole number/], [{ requests: '2.5' }, 'requests', /whole/],
    [{ cost: 'much' }, 'cost', /cost today/], [{ candidateCost: '-1' }, 'candidateCost', /smaller model/], [{ current: '=A1' }, 'current', /letter/]]) {
    assert.throws(() => start.typed({ ...fields, ...change }, today), error => error.field === field && text.test(error.message), field);
  }
  assert.equal(usage.parse(start.typed({ ...fields, task: 'Say "hi", then' }, today))[0].task, 'Say "hi", then');
});

test('saved work opens on another day with the same result, and more answers join it', () => {
  const csv = start.typed(fields, today), rows = usage.parse(csv), [item] = start.tasks(rows), pairs = start.answers(sheet(50), item, today), labels = read(pairs, 40);
  const back = start.open(start.save({ csv, item, pairs, labels }));
  assert.deepEqual(start.decide(back.rows, back.item, back.pairs, back.labels).item, start.decide(rows, item, pairs, labels).item);
  const more = start.renew(back.pairs, back.labels, start.answers(sheet(70), item, '2026-12-28')).pairs;
  assert.deepEqual([more.length, more.filter(pair => pair.date === today).length], [70, 50]);
  assert.equal(judge.matchingLabels(more, back.labels).length, 40, 'every label still fits');
  assert.throws(() => start.open('{"a":1}'), /not a file that this page saved/);
  assert.throws(() => start.open('hello'), /not a file that this page saved/);
});

test('replacing bad answers in the table cannot turn a no into a yes', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(60), item, today), labels = read(pairs, 60);
  for (const i of [3, 20, 41]) Object.assign(labels[i], { choice: 'current', critical: true });
  assert.equal(start.decide(rows, item, pairs, labels).item.status, 'Critical failure');
  const bad = new Set(labels.filter(one => one.critical).map(one => one.id)), text = change => 'request,current_answer,smaller_answer\n' + pairs.map(pair => [pair.messages[0].content, pair.current.text, bad.has(pair.id) ? change(pair) : pair.candidate.text].map(cell => '"' + cell.replaceAll('"', '""') + '"').join(',')).join('\n');
  for (const change of [pair => pair.current.text, pair => pair.current.text + ' Thank you.']) {
    const next = start.renew(pairs, labels, start.answers(text(change), item, today)), all = labels.concat(next.pairs.filter(pair => !labels.some(one => one.id === pair.id)).map(pair => label(pair)));
    assert.deepEqual([next.kept, next.pairs.length], [3, 63]);
    assert.equal(start.decide(rows, item, next.pairs, all).item.status, 'Critical failure');
  }
});

test('more answers never make the count of read answers jump', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(50), item, today), labels = read(pairs, 50);
  const { pairs: more } = start.renew(pairs, labels, start.answers(sheet(80), item, today));
  assert.deepEqual([start.progress(more, labels).read, start.progress(more, labels).left], [50, 30]);
});

test('a second candidate for the same task needs more good answers than the first', () => {
  const rows = typed(), [item] = start.tasks(rows), pairs = start.answers(sheet(80), item, today), labels = read(pairs, 45);
  const first = start.decide(rows, item, pairs, labels), later = start.decide(rows, item, pairs, labels, undefined, [{ candidate: 'Small, old instruction', since: '2026-12-01' }]);
  assert.deepEqual([first.item.status, later.item.status], ['Recommend', 'More samples needed']);
  assert.ok(later.shortest > 10, later.shortest);
});

test('a typed month covers thirty days and keeps its totals', () => {
  const rows = typed(), [item] = start.tasks(rows);
  assert.deepEqual([rows.length, rows[0].date, rows.at(-1).date], [30, '2026-11-21', today]);
  assert.deepEqual([item.requests, item.cost, item.candidateCost], [2000, 40e6, 5e6]);
  assert.equal(usage.parse(start.typed({ ...fields, requests: 7 }, today)).length, 7);
});

test('equal answers alone never end the reading', () => {
  const rows = typed(), [item] = start.tasks(rows), lines = Array.from({ length: 160 }, (_, i) => i < 140 ? `Queue for ${word(i)}?,Billing,Billing` : `Queue for ${word(i)}?,Billing,The billing team`);
  const pairs = start.answers('request,current_answer,smaller_answer\n' + lines.join('\n'), item, today), list = start.order(pairs);
  let labels = [], shown = [];
  for (;;) {
    const found = start.decide(rows, item, pairs, labels);
    shown.push([found.read, found.item.status, start.say(found).tone]);
    if (!found.next) break;
    labels = [...labels, label(found.next)];
  }
  assert.equal(shown.length, 21);
  assert.ok(shown.some(([read, status]) => read < 10 && status === 'Recommend'), 'the rule alone would say yes before ten answers are read');
  assert.ok(shown.every(([read, , tone]) => tone !== 'go' || read >= 10));
  assert.equal(shown.at(-1)[2], 'go');
  const all = start.answers('request,current_answer,smaller_answer\n' + lines.slice(0, 140).join('\n'), item, today);
  assert.equal(start.say(start.decide(rows, item, all, [])).tone, 'go', 'nothing is left to read');
});

test('a colleague is asked for everything that the page needs', () => {
  for (const part of ['request, current_answer and smaller_answer', 'at random', 'usage page', 'price list', 'private data']) assert.ok(start.wanted.includes(part), part);
});

test('the spaces in a JSON answer do not give away the model', () => {
  assert.equal(start.words({ text: '{"queue":"billing"}' }), start.words({ text: '{ "queue" :  "billing" }\n' }));
  assert.equal(start.words({ text: '{ not JSON' }), '{ not JSON');
});
