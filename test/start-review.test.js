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
