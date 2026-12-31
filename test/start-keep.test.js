'use strict';

// What the page First decision keeps, and what it hides while somebody reads. Found by an outside review. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./start-page');
const start = require('../src/start');
const usage = require('../src/usage');
const judge = require('../src/judge');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), today = '2026-12-20', head = 'request,current_answer,smaller_answer\n';
const fields = { task: 'Triage', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
const line = (name, i, kind) => `${name} ${word(i)}?,Yes ${word(i)},${kind === 'equal' ? 'Yes ' + word(i) : kind === 'bad' ? 'Wrong ' + word(i) : 'Sure ' + word(i)}`;
const lines = (name, n, kind) => Array.from({ length: n }, (_, i) => line(name, i, kind));
const rows = usage.parse(start.typed(fields, today)), [item] = start.tasks(rows);
const answers = list => start.answers(head + list.join('\n'), item, today);
const label = pair => ({ id: pair.id, hash: judge.answerHash(pair), choice: pair.candidate.text.startsWith('Wrong') ? 'current' : 'same', critical: false });
const readAll = (pairs, labels, most = Infinity) => { for (let n = 0, next; n < most && (next = start.progress(pairs, labels).next); n++) labels = [...labels, label(next)]; return labels; };
const side = (get, small) => get('a').textContent.startsWith(small) ? 'a' : 'b', other = letter => letter === 'a' ? 'b' : 'a';

test('1. a second table treats all unread answers alike', () => {
  const first = answers([...lines('Old equal', 60, 'equal'), ...lines('Old bad', 40, 'bad')]);
  const { pairs } = start.renew(first, [], answers(lines('New', 12, 'good'))), labels = readAll(pairs, []);
  assert.notEqual(start.decide(rows, item, pairs, labels).item.status, 'Recommend');
  const old = pairs.filter(pair => pair.messages[0].content.startsWith('Old')), seen = start.progress(first, []);
  assert.deepEqual(old.map(pair => pair.id).sort(), [...seen.taken, seen.next].map(pair => pair.id).sort(), 'only what the reading order had reached stays');
});

test('1b. weekly tables with some answers read from each do not favour a model under the goal', () => {
  let state = 9, wrong = 0;
  const random = () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
  const runs = 60;
  for (let run = 0; run < runs; run++) {
    let pairs = [], labels = [];
    for (let week = 0; week < 3; week++) {
      const table = Array.from({ length: 100 }, (_, i) => line('Run ' + word(run) + ' week ' + word(week), i, random() < 0.6 ? 'equal' : random() < 0.7475 ? 'good' : 'bad'));
      ({ pairs } = start.renew(pairs, labels, answers(table)));
      labels = readAll(pairs, judge.matchingLabels(pairs, labels), 15);
      if (start.decide(rows, item, pairs, labels).item.status === 'Recommend') { wrong++; break; }
    }
  }
  assert.ok(wrong / runs <= 0.1, wrong + ' of ' + runs);
});

const line2 = (task, candidate, counts) => `\n2026-12-01,P,T,${task},Large,${candidate},1000,10,1,${counts}`;
test('2. typed costs and another usage file keep what the first file knew about every task', async () => {
  const { get, enter, open, choose } = page();
  await open('usage', usage.header + line2('Alpha', 'Small', '0,0,0') + line2('Beta', 'Small', '60,59,1') + line2('Gamma', 'Tiny', '60,30,0'));
  await enter({ ...fields, task: 'Alpha' });
  await enter({ ...fields, task: 'Beta' });
  assert.match(get('costProblem').textContent, /earlier checks/, 'the serious mistake of Beta is not forgotten');
  await enter({ ...fields, task: 'Gamma' });
  assert.equal(get('costProblem').hidden, true);
  await open('answers', head + lines('Q', 60, 'good').join('\n'));
  for (let i = 0; i < 45; i++) choose('same');
  assert.doesNotMatch(get('decision').text, /Switch to/, 'Tiny was tried for Gamma before');
});

test('2b. saved work keeps the other tasks and stores each usage file once', async () => {
  const first = page(), big = usage.header + Array.from({ length: 30 }, (_, i) => line2('Task ' + word(i), 'Small', '60,59,1')).join('');
  await first.open('usage', big);
  await first.enter({ ...fields, task: 'Other' });
  first.get('save').events.click();
  const text = first.saved.at(-1), back = page();
  assert.equal(text.split(usage.header).length - 1, 2, 'the big file once, and the typed one');
  await back.open('saved', text);
  await back.enter({ ...fields, task: 'Task ' + word(7) });
  assert.match(back.get('costProblem').textContent, /earlier checks/);
});

test('4. undo takes back one answer, and never after the decision was shown', async () => {
  const { raw, enter, open, choose } = page();
  await enter(fields);
  await open('answers', head + lines('Q', 50, 'good').join('\n'));
  for (let i = 0; i < 5; i++) choose('same');
  raw('undo').events.click();
  assert.match(raw('count').textContent, /^4 read/);
  assert.equal(raw('undo').disabled, true);
  raw('undo').events.click();
  assert.match(raw('count').textContent, /^4 read/);
  choose('same');
  assert.equal(raw('undo').disabled, false);
  raw('stop').events.click();
  assert.equal(raw('undo').disabled, true);
  raw('undo').events.click();
  assert.match(raw('count').textContent, /^5 read/);
});

test('4b. a slip on the very last answer can be corrected before the decision', async () => {
  const { raw, enter, open, choose } = page();
  await enter(fields);
  await open('answers', head + lines('Q', 3, 'good').join('\n'));
  for (let i = 0; i < 3; i++) choose('same');
  assert.equal(raw('decision').hidden, true);
  assert.equal(raw('stop').hidden, false);
  raw('undo').events.click();
  assert.match(raw('count').textContent, /^2 read, 1 left/);
});

test('5. another spelling of a name is the same model', async () => {
  const { get, enter, open, choose } = page();
  await enter(fields);
  await open('answers', head + lines('Q', 50, 'bad').join('\n'));
  for (let i = 0; i < 50; i++) choose(other(side(get, 'Wrong')));
  assert.match(get('decision').text, /Keep Large/);
  for (const change of [{ current: 'large' }, { task: 'triage' }, { candidate: 'SMALL' }, { task: ' Triage ', current: 'LARGE' }]) {
    await enter({ ...fields, ...change });
    assert.match(get('count').textContent, /^50 read/, JSON.stringify(change));
  }
  await open('usage', usage.header + '\n2026-12-01,P,T,Triage,large,Small,1000,10,1,0,0,0');
  assert.match(get('costProblem').textContent, /large.*Large|Large.*large/);
});

test('6. nothing tells the reader which model won, until the reader stops', async () => {
  const { raw, enter, open, choose } = page();
  await enter(fields);
  await open('answers', head + [...lines('Good', 30, 'good'), ...lines('Bad', 30, 'bad')].join('\n'));
  const visible = () => ['soFar', 'count', 'decision', 'next', 'decisionDone', 'kept', 'finished'].filter(id => !raw(id).hidden).map(id => raw(id).text).join(' ');
  for (let i = 0; i < 20; i++) {
    choose('a');
    assert.doesNotMatch(visible(), /good enough|Keep|Switch|rejected|serious|in a row|[0-9]+ of [0-9]+/, visible());
  }
  const before = visible();
  assert.match(before, /At least 40/);
  raw('stop').events.click();
  assert.match(raw('decision').text, /Keep Large/);
  assert.equal(raw('read').hidden, true);
  raw('more').events.click();
  assert.equal(raw('read').hidden, false);
  assert.equal(raw('decision').hidden, true);
});

test('7. rows that ask the same question are named when the table opens', async () => {
  const { raw, enter, open } = page();
  await enter(fields);
  await open('answers', head + Array.from({ length: 60 }, (_, i) => `Where is order ${5000 + i}?,It left on day ${i},Order ${5000 + i} is on its way`).join('\n'));
  assert.match(raw('copies').textContent, /60 answers.*only 1 different question/);
  assert.equal(raw('copies').hidden, false);
});

test('9. leaving with unsaved labels asks first', async () => {
  const { raw, enter, open, choose, windowEvents } = page(), asks = () => { let asked = false; windowEvents.beforeunload({ preventDefault() { asked = true; } }); return asked; };
  await enter(fields);
  await open('answers', head + lines('Q', 5, 'good').join('\n'));
  assert.equal(asks(), false);
  choose('same');
  assert.equal(asks(), true);
  raw('save').events.click();
  assert.equal(asks(), false);
  choose('same');
  assert.equal(asks(), true);
});

test('8. money and files that do not fit say what to do', async () => {
  const { raw, enter, open } = page();
  for (const [cost, text] of [['€40', /US dollars/], ['40,50', /40\.50/], ['₹900', /US dollars/]]) {
    await enter({ ...fields, cost });
    assert.match(raw('costProblem').textContent, text, cost);
  }
  await enter(fields);
  await open('answers', 'PK\u0003\u0004 binary');
  assert.match(raw('readProblem').textContent, /Excel.*CSV/);
});
