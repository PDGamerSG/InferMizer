'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const page = require('./start-page');
const checks = require('../src/checks'), engine = require('../src/engine'), usage = require('../src/usage');

const word = i => i.toString(26).replace(/\d/g, d => 'qrstuvwxyz'[d]);
const fields = { task: 'Refunds', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
// Answers of the smaller model begin with SM, so that a test knows the side that a reader does not know.
const sheet = (n, { from = 0, small = (i, w) => 'SM ' + w } = {}) => 'request,current_answer,smaller_answer\n' + Array.from({ length: n }, (_, i) => { const w = word(i + from); return `Ask ${w},CU ${w},${small(i, w)}`; }).join('\n');
const side = at => at.raw('a').textContent.startsWith('SM') ? 'A' : 'B', other = one => one === 'A' ? 'B' : 'A';
function read(at, most = Infinity, serious = () => false) {
  if (!at.raw('more').hidden) at.raw('more').events.click();
  for (let i = 0; !at.raw('read').hidden && i < most; i++) { if (serious(i)) at.raw('serious' + side(at)).checked = true; at.choose('same'); }
}
const button = (at, name) => { const find = node => node?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child)), undefined); find(at.raw('next')).events.click(); return at.saved.at(-1); };
const status = file => JSON.parse(file.split('\n').find(line => line.includes('"decision"'))).status;
/** What the workspace says after somebody adds the usage and the checks files. */
function workspace(at, ...files) {
  at.get('decision');
  let rows = usage.parse(button(at, 'Download the usage CSV'));
  for (const file of files.length ? files : [button(at, 'Download the checks file')]) rows = checks.add(rows, file).rows;
  return engine.analyze(rows).workloads.map(item => item.status).join();
}

test('a serious mistake stays when the example was opened after it', async () => {
  const own = { ...fields, task: 'Short team texts', cost: '18', candidateCost: '1.80' }, at = page();
  at.confirm(() => true);
  await at.enter(own);
  await at.open('answers', sheet(60));
  read(at, 60, i => i === 3);
  assert.match(at.get('decision').text, /1 serious mistake/);
  await at.raw('example').events.click();
  at.raw('save').events.click();
  const saved = at.saved.at(-1);
  // The costs on the page are invented, so own answers do not belong to them.
  await at.open('answers', sheet(60, { from: 100 }));
  assert.match(at.raw('readProblem').textContent, /example.*step 1/);
  const again = page();
  await again.open('saved', saved);
  for (const one of [at, again]) {
    await one.enter(own);
    await one.open('answers', sheet(60, { from: 100 }));
    read(one);
    assert.match(one.get('decision').text, /1 serious mistake/);
    assert.equal(one.raw('exampleNote').textContent, '');
  }
});

test('the page, its checks file and the workspace agree after the costs were corrected', async () => {
  for (const [before, after, expected] of [['50', '5', 'Recommend'], ['5', '50', 'No savings']]) {
    const at = page();
    await at.enter({ ...fields, candidateCost: before });
    await at.open('answers', sheet(60));
    read(at);
    await at.enter({ ...fields, candidateCost: after });
    assert.match(at.get('decision').text, expected === 'Recommend' ? /^Switch to Small/ : /^Keep Large/);
    assert.equal(status(button(at, 'Download the checks file')), expected);
    assert.equal(workspace(at), expected);
  }
});

test('very small costs give one answer everywhere', async () => {
  for (const cost of [{ requests: '1000000', cost: '1.5', candidateCost: '0.2' }, { requests: '2000', cost: '0.004', candidateCost: '0.003' }, { requests: '2000', cost: '0.001', candidateCost: '0.0001' }]) {
    const at = page();
    await at.enter({ ...fields, ...cost });
    await at.open('answers', sheet(60));
    read(at);
    assert.match(at.get('decision').text, /^Switch to Small/);
    assert.equal(status(button(at, 'Download the checks file')), 'Recommend', JSON.stringify(cost));
    assert.equal(workspace(at), 'Recommend', JSON.stringify(cost));
  }
});

test('the workspace waits for the unread answers that the page waits for', async () => {
  const at = page();
  await at.enter(fields);
  await at.open('answers', sheet(120, { small: (i, w) => i < 117 ? 'CU ' + w : 'SM ' + w }));
  assert.match(at.get('decision').text, /^Read 3 more answers first/);
  const early = button(at, 'Download the checks file');
  assert.equal(workspace(at, early), 'On hold');
  const [item] = engine.analyze(checks.add(usage.parse(at.saved.at(-1)), early).rows).workloads, words = require('../src/explain').explain(item);
  assert.equal(words.tone, 'wait');
  assert.match(words.reason, /still unread/);
  assert.match(button(at, 'Download one page to sign'), /Not yet[^]*3 that differ are still unread/);
  await new Promise(done => setTimeout(done, 5));
  read(at);
  at.get('decision');
  const full = button(at, 'Download the checks file');
  for (const files of [[full], [early, full], [full, early]]) assert.equal(workspace(at, ...files), 'Recommend');
});

test('while somebody reads, the page does not show which model a serious mark hit', async () => {
  const hints = [];
  for (const whose of [undefined, side, at => other(side(at))]) {
    const at = page(), seen = [];
    await at.enter(fields);
    await at.open('answers', sheet(80));
    for (let i = 0; i < 60; i++) {
      if (i === 5 && whose) at.raw('serious' + whose(at)).checked = true;
      at.raw('choices').events.click({ target: { dataset: { choice: 'same' } } });
      seen.push(at.raw('soFar').textContent);
    }
    hints.push(seen);
  }
  assert.deepEqual(hints[1], hints[0]);
  assert.deepEqual(hints[2], hints[0]);
});

test('missing answers decide nothing on the screen before the reader stops', async () => {
  const at = page();
  await at.enter(fields);
  await at.open('answers', sheet(80, { small: (i, w) => i < 40 ? '' : 'SM ' + w }));
  assert.equal(at.raw('decision').hidden, true);
  assert.equal(at.raw('stop').hidden, false);
  at.raw('choices').events.click({ target: { dataset: { choice: 'same' } } });
  at.raw('undo').events.click();
  assert.equal(at.raw('decision').hidden, true);
  assert.match(at.get('decision').text, /^Keep Large/);
});

test('the hint while reading follows corrected costs', async () => {
  const at = page();
  await at.enter({ ...fields, candidateCost: '50' });
  await at.open('answers', sheet(80));
  for (let i = 0; i < 45; i++) at.raw('choices').events.click({ target: { dataset: { choice: i % 8 ? 'same' : side(at) === 'A' ? 'b' : 'a' } } });
  assert.match(at.raw('soFar').textContent, /There is enough/);
  await at.enter(fields);
  assert.doesNotMatch(at.raw('soFar').textContent, /There is enough/);
});

test('the page names a list of rejected answers only if there is one', async () => {
  const at = page(), dear = page(), bad = page();
  await at.enter(fields);
  await at.open('answers', sheet(60, { small: () => '' }));
  assert.match(at.get('next').text, /no answer or one in a wrong form/);
  await dear.enter({ ...fields, candidateCost: '40' });
  await dear.open('answers', sheet(60));
  read(dear);
  await bad.enter(fields);
  await bad.open('answers', sheet(60));
  while (!bad.raw('read').hidden) bad.choose(side(bad) === 'A' ? 'b' : 'a');
  for (const one of [at, dear]) assert.doesNotMatch(one.get('next').text, /rejected answers below/);
  assert.match(bad.get('next').text, /rejected answers below/);
});

test('a problem names the row that a spreadsheet shows, also after blank rows', async () => {
  const at = page(), head = 'request,current_answer,smaller_answer\n';
  await at.enter(fields);
  for (const [text, row] of [[head + 'A,B,C\n\n\n\nD,,F', 6], [head + '"A\n1\n2",B,C\nD,,F', 3], ['\n\n' + head + 'D,,F', 4], [head.replace('\n', '\r\n') + '\r\nD,,F', 3]]) {
    await at.open('answers', text);
    assert.match(at.raw('readProblem').textContent, new RegExp('^Row ' + row + ':'), JSON.stringify(text));
  }
});

test('answers with other fields are not called equal or missing', async () => {
  const at = page();
  await at.enter(fields);
  await at.open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 45 }, (_, i) => `Ask ${word(i)},"{""a"":1}","{""b"":1}"`).join('\n'));
  assert.match(at.raw('count').textContent, /45 needed no reading, because both answers are equal, or one is missing or has a wrong form/);
});

test('serious mistakes from the usage file and from the reader are both named', async () => {
  const at = page(), lines = require('../src/start').typed(fields, '2026-12-01').split('\n');
  lines[1] = lines[1].replace(/0,0,0$/, '20,19,1');
  await at.open('usage', lines.join('\n'));
  await at.open('answers', sheet(60));
  read(at, 60, i => i < 3);
  assert.match(at.get('decision').text, /The usage file records 1 serious mistake for this task\. The reader marked 3 here/);
});

test('the checks of the example count in the workspace', async () => {
  const at = page();
  await at.raw('example').events.click();
  read(at);
  assert.equal(workspace(at), 'Recommend');
});

test('a share of the costs is a whole number, also without requests and with very high costs', () => {
  const start = require('../src/start');
  for (const [requests, cost] of [[0, 5e6], [1, 0], [999999999, 1e15 - 1], [7, 1e15 - 1]]) {
    const pairs = start.price(Array.from({ length: 50 }, (_, i) => ({ id: 'read ' + i, messages: [], current: { text: 'a' + i }, candidate: { text: 'b' } })), { requests, cost, candidateCost: 0 });
    for (const pair of pairs) assert.ok(Number.isSafeInteger(pair.current.costMicros) && pair.current.costMicros >= 0 && pair.candidate.costMicros === 0, requests + ' ' + pair.current.costMicros);
  }
});
