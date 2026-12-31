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

test('a click with 2000 open answers takes under 100 ms', t => {
  const list = pairs(2000), first = start.progress(list, []).next;
  const before = performance.now(), labels = [label(first)];
  const result = start.decide(rows, item, list, labels);
  start.rejected(list, labels);
  const ms = performance.now() - before;
  t.diagnostic(ms.toFixed(2) + ' ms');
  assert.equal(result.left, 1999);
  assert.ok(ms < 100, ms + ' ms');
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
