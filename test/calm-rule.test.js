'use strict';

// Faults that a review of the two-step rule found. Each test drives the page as a person would.
const assert = require('node:assert/strict');
const test = require('node:test');
const page = require('./start-page');
const checks = require('../src/checks'), engine = require('../src/engine'), usage = require('../src/usage'), start = require('../src/start');

const word = i => i.toString(26).replace(/\d/g, d => 'qrstuvwxyz'[d]);
const fields = { task: 'Refunds', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
const sheet = (n, from, ask = i => 'Ask ' + word(i)) => 'request,current_answer,smaller_answer\n' + Array.from({ length: n }, (_, i) => `${ask(i + from)},CU ${word(i + from)},SM ${word(i + from)}`).join('\n');
const add = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const first = '2027-01-04';
/** Reads on. The first `bad` answers on the screen are worse. */
function read(at, bad = 0) {
  if (!at.raw('more').hidden) at.raw('more').events.click();
  for (let i = 0; !at.raw('read').hidden; i++) at.choose(i < bad ? at.raw('a').textContent.startsWith('SM') ? 'b' : 'a' : 'same');
}
async function switched(good) {
  const at = page({ today: first });
  await at.enter(fields);
  await at.open('answers', sheet(good, 0));
  read(at);
  at.get('decision');
  at.raw('switched').value = first;
  await at.raw('switch').events.submit({ preventDefault() {} });
  at.count = good;
  at.table = async (n, bad = 0, ask) => { await at.open('answers', sheet(n, at.count, ask)); at.count += n; read(at, bad); };
  return at;
}
const step5 = at => { at.get('decision'); return at.raw('watchText').text; };
const button = (at, name) => { at.get('decision'); const find = node => node?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child)), undefined); find(at.raw('next')).events.click(); return at.saved.at(-1); };
const signed = at => button(at, 'Download one page to sign').replace(/<style>[^]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const save = at => { at.raw('save').events.click(); return at.saved.at(-1); };
async function reopen(at, today) { const b = page({ today }); await b.open('saved', save(at)); b.count = at.count; b.table = async (n, bad = 0) => { await b.open('answers', sheet(n, b.count)); b.count += n; read(b, bad); }; return b; }

test('copies of a question that all fail are no “approval still holds”', async () => {
  const all = await switched(60), some = await switched(60);
  all.setToday(add(first, 1));
  await all.table(25, 25, i => 'Where is order ' + (5000 + i) + '?');
  assert.match(step5(all), /^Go back to Large/);
  assert.match(signed(all), /Go back to the current model/);
  // Ten failing copies among good answers can be one cause. That is a doubt.
  some.setToday(add(first, 1));
  await some.open('answers', sheet(15, 60) + '\n' + Array.from({ length: 10 }, (_, i) => `Where is order ${5000 + i}?,CU ${i}x,SM ${i}x`).join('\n'));
  if (!some.raw('more').hidden) some.raw('more').events.click();
  while (!some.raw('read').hidden) some.choose(some.raw('request').textContent.startsWith('Where') ? some.raw('a').textContent.startsWith('SM') ? 'b' : 'a' : 'same');
  assert.match(step5(some), /10 of the newest 25 answers were bad, copies included/);
  assert.doesNotMatch(step5(some), /The approval still holds|^Go back/);
});

test('after a fall, only new answers give another yes', async () => {
  const at = await switched(300);
  at.setToday(add(first, 1));
  await at.table(25, 7);
  assert.match(step5(at), /^Go back to Large/);
  at.raw('returned').events.click();
  for (const one of [at, await reopen(at, add(first, 1))]) {
    assert.match(one.get('decision').text, /^Not yet.*back on 2027-01-05.*do not count/);
    assert.equal(one.raw('switch').hidden, true);
    assert.match(signed(one), / Not yet .*do not count/);
    const file = button(one, 'Download the checks file');
    assert.match(file, /"status":"On hold"/);
    assert.deepEqual(engine.analyze(checks.add(usage.parse(start.typed(fields, first)), file).rows).workloads.map(item => item.status), ['On hold']);
    await one.table(40);
    assert.match(one.get('decision').text, /^Not yet/, 'the second try needs more than the first one');
    await one.table(40);
    assert.match(one.get('decision').text, /^Switch to Small/);
    assert.equal(one.raw('switch').hidden, false);
  }
});

test('a fall that was reached stays reached, also if nobody looked in between', async () => {
  const at = await switched(60);
  for (const [week, bad] of [[0, 8], [1, 0], [2, 0], [3, 0]]) { at.setToday(add(first, week * 7 + 1)); await at.table(25, bad); }
  assert.match(step5(at), /^Go back to Large/);
});

test('the page gives a reason that fits its answer, and says when the gateway is stricter', async () => {
  const at = await switched(60);
  at.setToday(add(first, 1));
  await at.table(25, 3);
  for (const text of [at.get('decision').text, signed(at)]) {
    assert.match(text, /The switch may go on/);
    assert.match(text, /3 of the 25 answers since the switch were bad/);
    assert.match(text, /The gateway is stricter/);
    assert.doesNotMatch(text, /at most 10 of 100/);
  }
  const doubt = await switched(60);
  doubt.setToday(add(first, 1));
  await doubt.table(25, 5);
  assert.match(step5(doubt), /more answers now.*The gateway is stricter/);
});

test('“nobody has read since” starts when the doubt was seen or when more reading was due', async () => {
  const at = await switched(60);
  at.setToday(add(first, 1));
  await at.open('answers', sheet(25, 60));
  at.count = 85;
  at.setToday(add(first, 10));
  read(at, 5);
  assert.match(step5(at), /^Read \d+ more answers now/);
  assert.doesNotMatch(signed(at), /Nobody has read/);
  const later = await reopen(at, add(first, 17));
  assert.match(step5(later), /^Since 2027-01-14 nobody has read/);
  assert.match(signed(later), /Nobody has read the answers that were asked for since 14 January 2027/);
  // Enough for one week. More are due when the next week begins, and late a week after that.
  const much = await switched(60);
  await much.table(125, 13);
  assert.match(step5(much), /^Do not move more requests\. Read on next week/);
  assert.match(signed(much), /No more requests may move\. More answers are due next week/);
  for (const [days, late] of [[7, false], [13, false], [14, true]]) {
    const one = await reopen(much, add(first, days));
    (late ? assert.match : assert.doesNotMatch)(step5(one), /nobody has read/, days + ' days');
  }
});

test('a newer “go back” of the page reaches the workspace, and a newer yes ends it', () => {
  const place = { task: 'Refunds', current: 'Large', candidate: 'Small' };
  const list = Array.from({ length: 100 }, (_, i) => { const id = (i + 1).toString(16).padStart(16, '0'); return { type: 'check', v: 1, date: first, employee: 'All people', team: 'One team', ...place, id, family: id, outcome: 'pass', critical: false, basis: 'person', sure: true, costMicros: 1000, candidateCostMicros: 100 }; });
  const file = (n, status, writer = 'First decision') => checks.file(list, status ? [{ ...place, status, reason: status + '.' }] : [], { writer, made: first + 'T10:0' + n + ':00.000Z' });
  const says = (...files) => { let rows = usage.parse(start.typed(fields, first)); for (const one of files) rows = checks.add(rows, one).rows; return engine.analyze(rows).workloads[0].status; };
  assert.equal(says(file(1, 'On hold'), file(2, 'Go back')), 'Go back');
  assert.equal(says(file(2, 'Go back'), file(1, 'On hold')), 'Go back');
  assert.equal(says(file(1, 'Go back'), file(2)), 'Recommend');
  assert.equal(says(file(1, 'Go back'), file(2, 'On hold', 'Judge')), 'Go back');
  assert.equal(says(file(2, 'On hold', 'Judge'), file(1, 'Go back')), 'Go back');
});

// Tables with copies: `bad` rows ask the same thing with another number and are worse, `good` rows are new questions.
async function copies(at, bad, good) {
  await at.open('answers', sheet(good, at.count) + (bad ? '\n' + Array.from({ length: bad }, (_, i) => `Where is order ${at.count * 100 + i}?,CU ${i}x,SM ${i}x`).join('\n') : ''));
  at.count += good;
  if (!at.raw('more').hidden) at.raw('more').events.click();
  while (!at.raw('read').hidden) at.choose(at.raw('request').textContent.startsWith('Where') ? at.raw('a').textContent.startsWith('SM') ? 'b' : 'a' : 'same');
}
test('a doubt from copies ends when the page says it ends, and a table of only bad copies is no chance', async () => {
  const at = await switched(300);
  at.setToday(add(first, 1));
  await copies(at, 8, 17);
  const more = Number(step5(at).match(/(\d+) good answers? in a row/)[1]);
  await at.table(more - 1);
  assert.match(step5(at), /more answers now/);
  await at.table(1);
  assert.doesNotMatch(step5(at), /more answers now|^Go back/);
  const all = await switched(300);
  all.setToday(add(first, 1));
  await copies(all, 25, 0);
  await all.table(60);
  assert.match(step5(all), /^Go back to Large.*25 of the 25 answers|^Go back to Large.*copies included/);
  assert.doesNotMatch(step5(all), /can be chance|it is chance/);
});

test('a fall counts for the next yes, also if the way back came from the version', async () => {
  const at = await switched(300), pairs = require('../src/judge');
  at.setToday(add(first, 1));
  const lines = Array.from({ length: 25 }, (_, i) => JSON.stringify({ id: 'g' + i, date: add(first, 1), employee: 'All people', team: 'One team', task: 'Refunds', currentModel: 'Large', candidateModel: 'Small', messages: [{ role: 'user', content: 'Gate ' + word(i) }], current: { text: 'CU ' + word(i), costMicros: 20 }, candidate: { text: 'SM ' + word(i), costMicros: 2, version: 'v1' } })).join('\n');
  assert.equal(pairs.parsePairs(lines).length, 25);
  await at.open('answers', lines);
  read(at, 8);
  at.get('decision');
  if (at.raw('returned').hidden) at.raw('otherVersion').events.click();
  at.get('decision');
  assert.equal(at.raw('returned').hidden, false);
  at.raw('returned').events.click();
  if (!at.raw('version').hidden) at.raw('sameVersion').events.click();
  assert.doesNotMatch(at.get('decision').text, /^Switch to/);
});

test('old answers and old questions give no second yes, but their bad answers count', async () => {
  const at = await switched(300);
  at.setToday(add(first, 1));
  await at.table(25, 8);
  at.get('decision');
  at.raw('returned').events.click();
  at.setToday(add(first, 3));
  const dated = (n, from, day) => sheet(n, from).split('\n').map((line, i) => line + (i ? ',' + day : ',date')).join('\n');
  await at.open('answers', dated(60, 0, '2026-12-20'));
  read(at);
  assert.match(at.get('decision').text, /^Not yet/);
  await at.open('answers', dated(60, 0, add(first, 2)));
  read(at);
  assert.match(at.get('decision').text, /^Not yet/, 'the same questions again');
  await at.open('answers', dated(60, 900, '2026-12-20'));
  read(at);
  assert.match(at.get('decision').text, /^Not yet/, 'new questions with old dates');
  await at.open('answers', sheet(50, 2000));
  read(at);
  assert.match(at.get('decision').text, /^Switch to Small/);
});

test('after a way back the page promises no number that is not enough', async () => {
  const at = await switched(150);
  at.setToday(add(first, 1));
  await at.table(25, 9);
  at.get('decision');
  at.raw('returned').events.click();
  for (const text of [at.get('decision').text + at.get('next').text, signed(at)]) {
    assert.doesNotMatch(text, /next \d+ answers|\d+ more good answers/);
    assert.match(text, /before the way back on 2027-01-05 do not count/);
  }
});

test('reading an old table counts as reading on that day', async () => {
  const at = await switched(60);
  at.setToday(add(first, 1));
  await at.table(25, 5);
  step5(at);
  at.setToday(add(first, 2));
  await at.open('answers', sheet(25, at.count));
  at.setToday(add(first, 10));
  read(at, 2);
  assert.doesNotMatch(step5(at), /nobody has read/);
  assert.doesNotMatch(signed(at), /Nobody has read/);
  assert.match(step5(await reopen(at, add(first, 17))), /^Since 2027-01-14 nobody has read/);
});

test('with several bad questions and their copies, the promised number is enough', async () => {
  const at = await switched(300);
  at.setToday(add(first, 1));
  const bad = ['Where is order', 'Who pays for parcel', 'When comes invoice'].flatMap((ask, k) => Array.from({ length: 3 }, (_, i) => `${ask} ${i + 1}?,CU ${k}${i}x,SM ${k}${i}x`));
  await at.open('answers', sheet(16, at.count) + '\n' + bad.join('\n'));
  at.count += 16;
  if (!at.raw('more').hidden) at.raw('more').events.click();
  while (!at.raw('read').hidden) at.choose(/^Wh/.test(at.raw('request').textContent) ? at.raw('a').textContent.startsWith('SM') ? 'b' : 'a' : 'same');
  const more = Number(step5(at).match(/(\d+) good answers? in a row/)[1]);
  await at.table(more);
  assert.doesNotMatch(step5(at), /more answers now|^Go back/);
});
