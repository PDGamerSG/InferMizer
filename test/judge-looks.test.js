'use strict';

// A person adds labels and looks again. The rate that the labels support must stay right after any number of looks.
const test = require('node:test');
const assert = require('node:assert/strict');
const judge = require('../src/judge');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
const pair = (i, more = {}) => {
  const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: 9, critical: false, reason: '' }));
  return { id: 'p' + i + (more.candidateModel ?? ''), date: '2026-12-02', employee: 'P', team: 'T', task: 'Replies', currentModel: 'large', candidateModel: 'small', messages: [{ role: 'user', content: 'Reply to ' + word(i) }],
    current: { text: 'Yes ' + word(i), costMicros: 1000 }, candidate: { text: 'Sure ' + word(i), costMicros: 100 }, judge: { model: 'grader', rubric: 'general-1', orders }, review: judge.combine(orders), ...more };
};
const label = (item, good = true) => ({ id: item.id, hash: judge.answerHash(item), choice: good ? 'same' : 'current', critical: false });
const pairs = Array.from({ length: 300 }, (_, i) => pair(i));
const proven = (list, labels, candidate = 'small') => judge.support(list, labels).find(item => item.candidate === candidate).proven;

test('a model just under the goal is rarely proven, also with a look after every five labels', () => {
  let state = 5, wrong = 0;
  const random = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const counts = new Map(), low = (passed, labels) => { const key = passed + '/' + labels; if (!counts.has(key)) counts.set(key, judge.stratifiedLower([{ size: 300, passed, labels }]).low); return counts.get(key); };
  for (let run = 0; run < 2000; run++) {
    for (let labels = 1, passed = 0; labels <= 300; labels++) {
      passed += random() < 0.899;
      if (labels >= 30 && labels % 5 === 0 && low(passed, labels) >= 0.9) { wrong++; break; }
    }
  }
  assert.ok(wrong / 2000 <= 0.05, wrong / 20 + '% of runs');
});

test('the page and the export use that rate', () => {
  assert.equal(proven(pairs, pairs.slice(0, 35).map(item => label(item))), false, '35 good labels were enough for one look only');
  assert.equal(proven(pairs, pairs.slice(0, 45).map(item => label(item))), true);
});

test('a candidate that was tried later needs more labels', () => {
  const later = pairs.map((_, i) => pair(i, { candidateModel: 'tiny', date: '2026-12-09' })), all = [...pairs, ...later];
  assert.equal(proven(all, later.slice(0, 45).map(item => label(item)), 'tiny'), false);
  assert.equal(proven(all, later.slice(0, 120).map(item => label(item)), 'tiny'), true);
  assert.equal(proven(all, pairs.slice(0, 45).map(item => label(item))), true, 'the first candidate is not changed');
});
