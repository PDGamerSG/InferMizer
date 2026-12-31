'use strict';

// The checks file carries what its writer decided. A reader may only become stricter by it. Everything is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const checks = require('../src/checks');
const engine = require('../src/engine');
const start = require('../src/start');
const judge = require('../src/judge');
const usage = require('../src/usage');

const day = n => new Date(Date.UTC(2026, 10, 1 + n)).toISOString().slice(0, 10), hex = n => n.toString(16).padStart(16, '0');
let next = 1;
const check = (more = {}) => { const id = hex(next++); return { type: 'check', v: 1, date: day(0), employee: 'P', team: 'S', task: 'Refund', current: 'Large', candidate: 'Small', id, family: id, outcome: 'pass', critical: false, basis: 'person', sure: true, costMicros: 1000, candidateCostMicros: 100, ...more }; };
const many = (n, more) => Array.from({ length: n }, () => check(more));
// What the page First decision exports, with a usage file that may say no.
function page(usageRow, bad = 0, n = 100) {
  const csv = usage.header + '\n' + usageRow + '\n', rows = usage.parse(csv), [item] = start.tasks(rows);
  const pairs = start.answers('request,current_answer,smaller_answer\n' + Array.from({ length: n }, (_, i) => `Question ${String.fromCharCode(97 + i % 26)}${String.fromCharCode(97 + Math.floor(i / 26))} please,Yes ${i},Sure ${i}`).join('\n'), item, day(10));
  const labels = start.order(pairs).map((pair, i) => ({ id: pair.id, hash: judge.answerHash(pair), choice: i < bad ? 'current' : 'same', critical: false }));
  return start.decide(rows, item, pairs, labels);
}
const row = tail => `${day(9)},P,S,Refund,Large,Small,1000,40,4,${tail}`;

const workspace = text => engine.analyze(checks.add(usage.parse(usage.header + '\n' + row('0,0,0') + '\n'), text).rows, 30).workloads[0].status;

test('a no from the usage file travels with the checks file', () => {
  assert.equal(workspace(page(row('0,0,0')).file), 'Recommend');
  for (const [tail, status] of [['100,99,1', 'Critical failure'], ['300,200,0', 'Totals disagree']]) {
    const result = page(row(tail));
    assert.equal(result.item.status, status);
    assert.equal(workspace(result.file), status);
    assert.deepEqual(checks.decisions(checks.parse(result.file)).map(one => [one.status, one.veto]), [[status, true]]);
  }
});
test('a language that fails stops the workspace too', () => {
  const pair = (i, text, ok) => ({ id: 'x' + i, date: day(1), employee: 'P', team: 'S', task: 'Refund', currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: text + ' ' + String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26)) }],
    current: { text: 'a' + i, costMicros: 1000 }, candidate: { text: 'b' + i, costMicros: 100 }, ok });
  const text = good => { const pairs = [...Array.from({ length: 300 }, (_, i) => pair(i, 'Where is my refund', true)), ...Array.from({ length: 20 }, (_, i) => pair(300 + i, 'मेरा पैसा कहाँ है', i < good))];
    return judge.checksFile(pairs.map(({ ok, ...one }) => one), pairs.map(one => ({ id: one.id, hash: judge.answerHash(one), choice: one.ok ? 'same' : 'current', critical: false }))); };
  assert.equal(workspace(text(20)), 'Recommend');
  assert.equal(workspace(text(8)), 'Below quality target');
  assert.match(checks.decisions(checks.parse(text(8)))[0].reason, /Devanagari script: only 8 of 20/);
});
test('in joined files the strictest decision counts, and a cut line is noticed', () => {
  const list = many(100), place = { task: 'Refund', current: 'Large', candidate: 'Small' }, yes = checks.file(list), no = checks.file(list, [{ ...place, status: 'Totals disagree', reason: 'Invented.', veto: true }]);
  for (const text of [yes + no, no + yes]) { assert.equal(workspace(text), 'Totals disagree'); assert.equal(checks.decisions(checks.parse(text))[0].status, 'Totals disagree'); }
  assert.throws(() => checks.parse(yes.split('\n').filter(line => !line.includes('"decision"')).join('\n')), /incomplete/);
});
