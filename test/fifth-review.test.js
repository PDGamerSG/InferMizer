'use strict';

// Faults that the fifth review found in the reading of check records. All data is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../src/engine');
const judge = require('../src/judge');
const usage = require('../src/usage');
const checks = require('../src/checks');

const today = '2026-12-31', word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]), day = d => '2026-12-' + String(d).padStart(2, '0');
let number = 0;
const pair = ({ q, bad, d = 1, ...more } = {}) => { const id = 'c' + ++number; return { id, date: day(d), employee: 'P', team: 'T', task: 'Triage', currentModel: 'large', candidateModel: 'small',
  messages: [{ role: 'user', content: q ?? 'Question ' + word(number) }], current: { text: 'Yes', costMicros: 1000 }, candidate: { text: bad ? '' : 'Yes', costMicros: 100, ...(bad && { error: 'Call failed' }) }, ...more }; };
const many = (n, make = {}) => Array.from({ length: n }, (_, i) => pair(typeof make === 'function' ? make(i) : make));
const graded = (item, bad, critical = false) => { const orders = [false, true].map(candidateFirst => ({ candidateFirst, current: 9, candidate: bad ? 4 : 9, critical, reason: '' }));
  return { ...item, candidate: { ...item.candidate, text: 'Other words' }, judge: { model: 'grader', rubric: 'general-1', orders }, review: judge.combine(orders) }; };
const label = (item, choice = 'same', critical = false) => ({ id: item.id, hash: judge.answerHash(item), choice, critical });
const bill = (people = ['P'], totals = '0,0,0') => usage.parse(usage.header + people.map(name => `\n2026-11-30,${name},T,Triage,large,small,5000,5,0.5,${totals}`).join(''));
const page = (rows, ...files) => engine.analyze(files.reduce((all, file) => usage.addChecks(all, file).rows, rows), { today }).workloads;
const small = list => list.find(item => item.candidate === 'small');
const decide = (pairs, labels = []) => small(judge.assess(pairs, labels).decisions);

test('1. the same questions that all fail later are not hidden by their first answers', () => {
  const first = Array.from({ length: 1000 }, (_, i) => pair({ q: 'Fixed ' + word(i) })), again = Array.from({ length: 100 }, (_, i) => pair({ q: 'Fixed ' + word(i), d: 5, bad: true }));
  const found = decide([...first, ...again]);
  assert.notEqual(found.status, 'Recommend', found.passed + ' of ' + found.checked);
  assert.notEqual(small(page(bill(), judge.checksFile(first), judge.checksFile(again))).status, 'Recommend');
});

test('1b. near copies count once for support, and a good model stays a good model', () => {
  // Each question comes five times and fails at random. The rate must stay near 95%, not near 77%.
  const pairs = Array.from({ length: 300 }, (_, i) => Array.from({ length: 5 }, (_, k) => pair({ q: 'Ask ' + word(i) + ' number ' + k, d: k + 1, bad: (i * 5 + k) % 20 === 7 }))).flat(), found = decide(pairs);
  assert.equal(found.checked, 300);
  assert.ok(found.passed / found.checked > 0.94 && found.passed / found.checked < 0.96, found.passed + ' of ' + found.checked);
  assert.equal(found.status, 'Recommend');
});

test('2. a failed near copy from an earlier day does not lift a hold', () => {
  const late = i => 'Late question ' + word(i), pairs = [...many(300), ...Array.from({ length: 100 }, (_, i) => pair({ d: 3, q: late(i), bad: i < 11 }))];
  assert.notEqual(decide(pairs).status, 'Recommend');
  assert.notEqual(decide([...pairs, pair({ d: 1, q: late(0), bad: true })]).status, 'Recommend');
});

test('3. single checks do not wipe out daily totals that prove a miss', () => {
  const file = judge.checksFile(many(60));
  assert.equal(small(page(bill(['P'], '200,100,0'))).status, 'Below quality target');
  const found = small(page(bill(['P'], '200,100,0'), file));
  assert.notEqual(found.status, 'Recommend');
  assert.equal(small(page(bill(['P'], '60,60,0'), file)).status, 'Recommend', 'totals that agree are no problem');
});

test('4. a file that was cut is refused', () => {
  const pairs = many(60);
  pairs[59].review = { decision: 'fail', critical: true };
  const text = judge.checksFile(pairs), lines = text.trimEnd().split('\n');
  assert.equal(checks.decide(checks.parse(text))[0].status, 'Critical failure');
  for (let cut = 1; cut <= 3; cut++) assert.throws(() => checks.parse(lines.slice(0, -cut).join('\n') + '\n'), /incomplete/i, cut + ' lines missing');
  assert.throws(() => checks.parse(lines.filter((_, i) => i !== 20).join('\n') + '\n'), /incomplete/i, 'a line in the middle');
  assert.equal(checks.decide(checks.parse(text + text))[0].status, 'Critical failure', 'two whole files');
});

test('5. a failure of another candidate never makes this one easier', () => {
  const pairs = [...many(60, { candidateModel: 'first' }), ...many(60, { candidateModel: 'second', d: 2 }), ...many(60, { d: 3 })], before = decide(pairs).penalty;
  for (const d of [1, 2, 3, 4]) for (const candidateModel of ['first', 'second', 'new']) {
    const after = decide([...pairs, pair({ candidateModel, d, bad: true })]).penalty;
    assert.ok(after >= before - 1e-9, candidateModel + ' on day ' + d + ': ' + before + ' then ' + after);
  }
});

test('6. a rejected answer never proves the judge', () => {
  // The sure checks alone are not enough here, because other candidates came first. Only a proven judge could approve.
  for (const earlier of [1, 2, 4]) for (const exact of [40, 80, 140, 200]) for (const judged of [40, 60, 80]) for (const count of [28, 29]) {
    const d = earlier + 1, others = Array.from({ length: earlier }, (_, i) => many(2, { candidateModel: 'z' + i, d: i + 1 })).flat();
    const items = many(judged, { d }).map(item => graded(item)), pairs = [...others, ...many(exact, { d }), ...items], labels = items.slice(0, count).map(item => label(item));
    for (const bad of [true, false]) {
      const more = graded(pair({ d }), bad), before = decide(pairs, labels).status, after = decide([...pairs, more], [...labels, label(more, 'current')]).status;
      if (before !== 'Recommend') assert.notEqual(after, 'Recommend', [earlier, exact, judged, count, bad] + ': ' + before);
    }
  }
});

test('7. a critical failure of one person blocks the task in the judge and on the page alike', () => {
  const pairs = [...many(100), ...many(100, { employee: 'Q' })];
  pairs[150].review = { decision: 'fail', critical: true };
  assert.equal(decide(pairs).status, 'Critical failure');
  assert.deepEqual(page(bill(['P', 'Q']), judge.checksFile(pairs)).map(item => item.status), ['Critical failure', 'Critical failure']);
});

test('8. a small newest group that clearly fails holds the switch, and the promised number of good answers ends it', () => {
  const topics = ['invoice', 'order', 'parcel', 'refund', 'ticket'], before = [...many(300), ...topics.map(name => pair({ q: 'Status of ' + name + ' 1' }))];
  const late = (n, bad) => Array.from({ length: n }, (_, i) => pair({ d: 9, q: 'Status of ' + topics[i % 5] + ' ' + (i + 2), bad: i < bad }));
  for (const [size, bad] of [[30, 30], [30, 12], [10, 8]]) assert.equal(decide([...before, ...late(size, bad)]).reason, 'recent', bad + ' of ' + size);
  assert.equal(decide([...before, ...late(30, 5)]).status, 'Recommend', 'five failures can be chance');
  for (const [size, bad] of [[30, 12], [60, 25], [100, 14], [250, 40]]) {
    const pairs = [...many(1500), ...many(size, i => ({ d: 9, bad: i < bad }))], { needed } = decide(pairs).hold;
    assert.equal(decide([...pairs, ...many(needed - 1, { d: 10 })]).reason, 'recent', size + ' ' + bad + ' ' + needed);
    assert.equal(decide([...pairs, ...many(needed, { d: 10 })]).status, 'Recommend', size + ' ' + bad + ' ' + needed);
  }
});

test('the quick test for a miss agrees with the search for the range', () => {
  const quick = (passed, total, goal) => engine.recentFailures([{ date: '2026-12-01', checked: total, passed }], goal) !== undefined;
  for (const goal of [0.8, 0.9, 0.95]) for (let total = 1; total < 100; total += 3) for (let passed = 0; passed <= total; passed++)
    assert.equal(quick(passed, total, goal), engine.sequence(passed, total).high < goal, [passed, total, goal].join());
});

// ---- Found by a reader who had not seen the code before ----

const csv = (...rows) => usage.parse(usage.header + ',compared,version\n' + rows.map(([date, candidate, checked, passed, more = '1,']) => `${date},P,T,Triage,large,${candidate},5000,5,0.5,${checked},${passed},0,${more}`).join('\n'));

test('F1. candidates in the usage file still count when single checks are added', () => {
  const earlier = Array.from({ length: 5 }, (_, i) => ['2026-11-0' + (i + 1), 'model' + i, 50, 40]), last = ['2026-11-20', 'small', 0, 0];
  const alone = small(page(csv(last), judge.checksFile(many(60)))), after = small(page(csv(...earlier, last), judge.checksFile(many(60))));
  assert.deepEqual([alone.status, alone.penalty], ['Recommend', 1]);
  assert.equal(after.status, 'More samples needed');
  assert.ok(after.penalty > 100, after.penalty);
  const stated = small(page(csv(['2026-11-20', 'small', 50, 50, '100,']), judge.checksFile(many(60))));
  assert.ok(stated.penalty >= 100, 'the stated number of compared models');
});

test('F2. a recent fall or a newer version in the totals is not hidden by single checks', () => {
  const fall = small(page(csv(['2026-11-01', 'small', 2000, 2000], ['2026-11-20', 'small', 100, 80]), judge.checksFile(many(100))));
  assert.equal(fall.status, 'Totals disagree');
  const file = version => judge.checksFile(many(100, i => ({ q: 'V ' + word(i) })).map(item => ({ ...item, candidate: { ...item.candidate, version } })));
  const newer = csv(['2026-12-05', 'small', 10, 5, '1,v2']);
  assert.equal(small(page(newer, file('v1'))).status, 'Totals disagree');
  assert.equal(small(page(csv(['2026-12-01', 'small', 40, 40, '1,v1']), file('v1'))).status, 'Recommend', 'the same version agrees');
  const { explain } = require('../src/explain');
  assert.match(explain(small(page(newer, file('v1'))), engine.policy).reason, /v2.*v1/);
  assert.match(explain(fall, engine.policy).reason, /20 of the newest 100/);
});

test('the same answers with more labels are other evidence for the gateway', () => {
  const { evidence } = require('../judge/run'), items = many(60).map(item => graded(item));
  const [few, more] = [5, 40].map(n => evidence(judge.assess(items, items.slice(0, n).map(item => label(item))).decisions)[0]);
  assert.deepEqual([few.hold, more.hold], ['Judge not checked', undefined]);
  assert.deepEqual([few.checked, few.passed], [more.checked, more.passed]);
  assert.notEqual(few.digest, more.digest);
});

test('another candidate keeps its first date from either file', () => {
  const list = [...many(10, i => ({ q: 'M ' + word(i), date: '2026-12-25', candidateModel: 'mid' })), ...many(60)];
  const rows = date => csv([date, 'mid', 50, 40], ['2026-12-20', 'small', 0, 0]);
  const result = small(page(rows('2026-11-01'), judge.checksFile(list)));
  assert.ok(result.penalty > 2, result.penalty);
});

test('a warning from the totals ends when a lower goal allows the answers', () => {
  const { explain } = require('../src/explain'), rows = page(csv(['2026-11-01', 'small', 2000, 2000], ['2026-11-20', 'small', 100, 80]), judge.checksFile(many(100)));
  const item = small(rows), limits = { ...engine.policy, threshold: 0.7 }, again = engine.reconsider([item], limits).workloads[0];
  assert.equal(again.status, 'Recommend');
  assert.doesNotMatch(explain(again, limits).reason, /totals/);
});

test('a newer version in the usage file counts even without checked answers', () => {
  const { explain } = require('../src/explain');
  const file = judge.checksFile(many(100, () => ({ q: 'N ' + word(++number) })).map(item => ({ ...item, candidate: { ...item.candidate, version: 'v1' } })));
  const newer = ['2026-12-05', 'small', 0, 0, '1,v2'];
  for (const [name, earlier] of [['v1 totals', ['2026-12-01', 'small', 100, 100, '1,v1']], ['only cost rows', ['2026-12-01', 'small', 0, 0, '1,v1']]]) {
    assert.equal(small(page(csv(earlier), file)).status, 'Recommend', name);
    const found = small(page(csv(earlier, newer), file));
    assert.equal(found.status, 'Totals disagree', name);
    assert.match(explain(found, engine.policy).reason, /version v2.*version v1/, name);
  }
  assert.equal(small(page(csv(newer), file)).status, 'Totals disagree', 'the newer version alone');
  assert.equal(small(page(csv(['2026-11-20', 'small', 0, 0, '1,v0']), file)).status, 'Recommend', 'an older version in the usage');
});
