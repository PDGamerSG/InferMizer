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
