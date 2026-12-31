'use strict';

// "Large" and "large " are one model. A mistake under one spelling must block the other. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./start-page');
const usage = require('../src/usage');
const engine = require('../src/engine');
const checks = require('../src/checks');
const judge = require('../src/judge');
const start = require('../src/start');

const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
const line = (date, person, task, current, candidate, counts) => `\n${date},${person},Team,${task},${current},${candidate},1000,10,1,${counts}`;
const spellings = [['T', 'Large', 'Small'], ['T', 'large', 'Small'], ['T', 'Large', 'small'], ['t', 'Large', 'Small'], ['T', 'LARGE', 'SMALL'], ['T', 'Ｌarge', 'Small']];
let number = 0;
const pair = ([task, currentModel, candidateModel], more = {}) => { const id = 'n' + ++number; return { id, date: '2026-12-02', employee: 'P', team: 'Team', task, currentModel, candidateModel, messages: [{ role: 'user', content: 'Ask ' + word(number) }],
  current: { text: 'Yes', costMicros: 1000 }, candidate: { text: 'Yes', costMicros: 100 }, ...more }; };
const bad = { candidate: { text: 'No', costMicros: 100 }, review: { decision: 'fail', critical: true } };

test('1. a serious mistake under another spelling blocks the page, the workspace and the judge', async () => {
  for (const other of spellings.slice(1)) {
    const text = usage.header + line('2026-12-01', 'P', ...spellings[0], '60,58,2') + line('2026-12-02', 'P', ...other, '0,0,0'), rows = usage.parse(text);
    assert.equal(start.tasks(rows).length, 1, other.join());
    const { get, open, choose } = page();
    await open('usage', text);
    await open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 60 }, (_, i) => `Q ${word(i)},Yes ${word(i)},Sure ${word(i)}`).join('\n'));
    for (let i = 0; i < 60; i++) choose('same');
    assert.doesNotMatch(get('decision').text, /Switch to/, other.join());

    const mixed = [pair(spellings[0], bad), ...Array.from({ length: 60 }, () => pair(other))];
    assert.deepEqual(judge.assess(mixed).decisions.map(item => item.status), ['Critical failure'], 'judge ' + other.join());
    const file = judge.checksFile(mixed);
    assert.deepEqual(checks.decide(checks.parse(file)).map(item => item.status), ['Critical failure']);
    const clean = usage.parse(usage.header + line('2026-12-01', 'P', ...other, '0,0,0'));
    assert.deepEqual(engine.analyze(usage.addChecks(clean, file).rows).workloads.map(item => item.status), ['Critical failure'], 'workspace ' + other.join());
  }
});

test('1b. a person with two spellings is one person, and a failure for that person counts', () => {
  const rows = usage.parse(usage.header + line('2026-12-01', 'Ana', ...spellings[0], '0,0,0') + line('2026-12-02', 'ana', ...spellings[0], '0,0,0'));
  assert.deepEqual(start.tasks(rows)[0].people, ['Ana']);
  const list = [...Array.from({ length: 300 }, () => pair(spellings[0], { employee: 'Ben' })), ...Array.from({ length: 30 }, (_, i) => pair(spellings[0], { employee: i % 2 ? 'Ana' : 'ANA', candidate: { text: '', error: 'Failed', costMicros: 100 } }))];
  const [found] = judge.assess(list).decisions;
  assert.equal(found.weak?.checked, 30);
});

test('1c. two spellings on one day say what is wrong, and a pairs file with another spelling is not dropped', () => {
  assert.throws(() => usage.parse(usage.header + line('2026-12-01', 'P', ...spellings[0], '0,0,0') + line('2026-12-01', 'P', ...spellings[1], '0,0,0')), /Row 3.*“large”.*“Large”/);
  const [item] = start.tasks(usage.parse(usage.header + line('2026-12-01', 'P', ...spellings[0], '0,0,0')));
  const pairs = start.answers(spellings.map(names => JSON.stringify(pair(names))).join('\n'), item, '2026-12-03');
  assert.equal(pairs.length, spellings.length);
  assert.deepEqual([...new Set(pairs.map(one => [one.task, one.currentModel, one.candidateModel].join()))], ['T,Large,Small']);
  assert.equal(start.answers('request,current_answer,smaller_answer,person\nHi,Yes,Sure,p', item, '2026-12-03')[0].employee, 'P');
});

test('1e. names that only look alike stay apart', () => {
  const rows = usage.parse(usage.header + line('2026-12-01', 'P', 'Area m²', 'Large', 'Small', '60,58,2') + line('2026-12-01', 'P', 'Area m2', 'Large', 'Small', '0,0,0'));
  assert.deepEqual(start.tasks(rows).map(item => item.task).sort(), ['Area m2', 'Area m²']);
});

test('1d. a candidate with two spellings is one try, not two', () => {
  const list = Array.from({ length: 60 }, (_, i) => pair(spellings[i % 2 ? 0 : 2]));
  const [found, ...rest] = judge.assess(list).decisions;
  assert.deepEqual([rest.length, found.checked, found.compared, found.status], [0, 60, 1, 'Recommend']);
});

const fields = { task: 'Triage', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
test('2. the hint under the answers cannot tell which model a choice was for', async () => {
  // Near the limit one more good or bad answer changes the result. The reader tries both choices and takes them back.
  const { raw, enter, open, choose } = page();
  await enter(fields);
  await open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 90 }, (_, i) => `Q ${word(i)},Yes ${word(i)},Sure ${word(i)}`).join('\n'));
  const small = () => raw('a').textContent.startsWith('Sure') ? 'a' : 'b';
  let changes = 0;
  for (let i = 0; i < 85; i++) {
    const seen = ['a', 'b', 'same'].map(choice => { choose(choice); const text = raw('soFar').textContent; raw('undo').events.click(); return text; });
    assert.equal(new Set(seen).size, 1, 'after ' + i + ' answers: ' + seen.join(' | '));
    const before = raw('soFar').textContent;
    choose(i === 5 ? (small() === 'a' ? 'b' : 'a') : 'same');
    changes += before !== raw('soFar').textContent;
  }
  assert.ok(changes > 0, 'the hint still changes at some point');
});

test('3. unsaved answers of another task still warn before leaving', async () => {
  const { raw, enter, open, choose, windowEvents } = page(), asks = () => { let asked = false; windowEvents.beforeunload({ preventDefault() { asked = true; } }); return asked; };
  await enter(fields);
  await open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 20 }, (_, i) => `Q ${word(i)},Yes ${word(i)},Sure ${word(i)}`).join('\n'));
  for (let i = 0; i < 10; i++) choose('same');
  await enter({ ...fields, candidate: 'Tiny' });
  assert.equal(asks(), true);
  raw('save').events.click();
  assert.equal(asks(), false);
});
