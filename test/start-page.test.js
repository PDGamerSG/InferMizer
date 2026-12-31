'use strict';

// The page start.html without a browser: its scripts run in order on simple elements.
const test = require('node:test');
const assert = require('node:assert/strict');
const page = require('./start-page');
const values = { task: 'Refund replies', current: 'Large', candidate: 'Small', requests: '2000', cost: '40', candidateCost: '5' };
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]);
const sheet = n => 'request,current_answer,smaller_answer\n' + Array.from({ length: n }, (_, i) => `Refund ${word(i)},Yes ${word(i)},Done ${word(i)}`).join('\n');

test('a new person goes from typed numbers to a decision and its files', async () => {
  const { get, saved, choose, enter, open, focused } = page();
  assert.equal(get('decision').hidden, true);
  await enter({ ...values, cost: 'much' });
  assert.match(get('costProblem').textContent, /cost today/);
  assert.deepEqual([focused(), get('cost').attributes['aria-invalid']], ['cost', 'true']);
  await enter(values);
  assert.deepEqual([get('costProblem').hidden, focused()], [true, 'readTitle']);
  await open('answers', 'a,b\n1,2');
  assert.match(get('readProblem').textContent, /columns/);
  await open('answers', sheet(60));
  assert.equal(get('count').textContent, '0 read, 60 left');
  assert.match(get('soFar').textContent, /At least 40/);
  for (let i = 0; i < 39; i++) choose('same');
  assert.match(get('decision').text, /Keep Large/);
  for (let i = 0; i < 10; i++) choose('same');
  assert.match(get('decision').text, /Switch to Small/);
  const button = name => { const find = item => item?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child)), undefined); return find(get('next')); };
  assert.ok(button('Download the checks file'));
  get('save').events.click();
  const again = page();
  await again.open('saved', saved.at(-1));
  assert.equal(again.get('decision').text, get('decision').text);
  assert.equal(again.get('count').textContent, '49 read, 11 left');
  get('undo').events.click();
  assert.equal(get('count').textContent, '49 read, 11 left', 'the decision was shown, so nothing is taken back');
  choose('same');
  get('undo').events.click();
  assert.equal(get('count').textContent, '49 read, 11 left');
});

test('the page hides which model wrote an answer, and a choice counts for the right one', async () => {
  const { get, choose, enter, open } = page();
  await enter(values);
  await open('answers', sheet(60));
  let left = 0;
  for (let i = 0; i < 45; i++) {
    const smallerIsA = get('a').textContent.startsWith('Done');
    left += smallerIsA;
    assert.doesNotMatch(get('a').textContent + get('b').textContent, /Large|Small/);
    choose(smallerIsA ? 'b' : 'a');
  }
  assert.ok(left > 10 && left < 35, 'the sides change: ' + left);
  assert.match(get('decision').text, /0 of 45/);
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('a serious mistake of the smaller model stops the switch', async () => {
  const { get, choose, enter, open } = page();
  await enter(values);
  await open('answers', sheet(60));
  get(get('a').textContent.startsWith('Done') ? 'seriousA' : 'seriousB').checked = true;
  choose('same');
  for (let i = 0; i < 59; i++) choose('same');
  assert.match(get('decision').text, /serious mistake/);
  assert.doesNotMatch(get('decision').text, /Switch/);
});

test('the example says that it is invented', async () => {
  const { get } = page();
  await get('example').events.click();
  assert.match(get('exampleNote').textContent, /invented/);
  assert.match(get('count').textContent, /^30 read/);
  assert.equal(get('decisionDone').textContent, 'Invented example');
});

test('a new table keeps the rejected answers, and a new name starts a second try', async () => {
  const { get, saved, choose, enter, open } = page();
  await enter(values);
  await open('answers', sheet(50));
  get(get('a').textContent.startsWith('Done') ? 'seriousA' : 'seriousB').checked = true;
  for (let i = 0; i < 50; i++) choose('same');
  assert.match(get('next').text, /1 rejected answer.*Serious mistake/s);
  await open('answers', sheet(50).replaceAll(',Done', ',Fine'));
  assert.match(get('kept').textContent, /50 answers that you read before are not in this table/);
  for (let i = 0; i < 50; i++) choose('same');
  assert.match(get('decision').text, /serious mistake/);
  await enter({ ...values, candidate: 'Small, new instruction' });
  assert.equal(get('count').textContent, '');
  await open('answers', sheet(60));
  for (let i = 0; i < 45; i++) choose('same');
  assert.doesNotMatch(get('decision').text, /Switch/, 'the second try needs more');
  const button = name => { const find = item => item?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child)), undefined); return find(get('next')); };
  button('Download the full report').events.click();
  assert.match(saved.at(-1), /Tried before for this task: Small\./);
  await enter(values);
  assert.match(get('decision').text, /serious mistake/, 'the first try is still there');
});

test('the report names the rejected answers and cannot be broken by their text', async () => {
  const { get, saved, choose, enter, open } = page();
  await enter(values);
  await open('answers', 'request,current_answer,smaller_answer\n"# Hi <b>you</b>","Yes","No | *never*"');
  choose(get('a').textContent.startsWith('No') ? 'b' : 'a');
  const find = item => item?.children?.reduce((found, child) => found ?? (child?.text === 'Download the full report' ? child : find(child)), undefined);
  find(get('next')).events.click();
  assert.match(saved.at(-1), /Rejected answers of Small \(1\)/);
  assert.match(saved.at(-1), /> \\# Hi &lt;b&gt;you&lt;\/b&gt;/);
  assert.match(saved.at(-1), /No \\\| \\\*never\\\*/);
});

test('the numbers that differ between two answers are named, and accepted ones come up again before anybody signs', async () => {
  const at = page();
  await at.enter({ task: 'Refunds', current: 'Large', candidate: 'Small', requests: '1000', cost: '40', candidateCost: '4' });
  const word = i => String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26));
  await at.open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 70 }, (_, i) => `Question ${word(i)},We sent $446 for ${word(i)}.,You get ${i < 3 ? '$4460' : '$446'} for ${word(i)}.`).join('\n'));
  let warned = 0;
  for (let n = 0; !at.raw('read').hidden && n < 90; n++) {
    const both = at.raw('a').textContent + at.raw('b').textContent, differ = /4460/.test(both);
    assert.equal(at.raw('numbers').hidden, !differ);
    // The note names both sides and no model.
    if (differ) { warned++; assert.match(at.raw('numbers').textContent, /Only in A: .*Only in B: /); assert.doesNotMatch(at.raw('numbers').textContent, /Large|Small/); }
    at.choose('same');
  }
  assert.equal(warned, 3);
  at.raw('stop').events.click();
  assert.match(at.raw('next').text, /In 3 answers that you accepted, the numbers are not the same as in today’s answer, or may differ\. Look at them again before anybody signs/);
  assert.match(at.raw('next').text, /\$4460/);
  // The person who signs sees them too, and so does the full report.
  const press = name => { const find = node => node?.children?.reduce((found, child) => found ?? (child?.text === name ? child : find(child)), undefined); find(at.raw('next')).events.click(); return at.saved.at(-1); };
  assert.match(press('Download one page to sign'), /Accepted answers with other numbers<\/h2>[^]*\$4460/);
  assert.match(press('Download the full report'), /## Accepted answers with other numbers \(3\)[^]*4460/);
});
test('the example asks before it takes the place of own work', async () => {
  const at = page(), fields = { task: 'Refunds', current: 'Large', candidate: 'Small', requests: '1000', cost: '40', candidateCost: '4' };
  await at.enter(fields);
  await at.open('answers', 'request,current_answer,smaller_answer\n' + Array.from({ length: 45 }, (_, i) => `Question ${String.fromCharCode(97 + i % 26)}${i > 25 ? 'x' : ''},Yes,No`).join('\n'));
  // Nothing is read yet, so nothing is lost. After one answer the page asks.
  at.choose('same');
  const asked = [];
  at.confirm(text => { asked.push(text); return false; });
  await at.raw('example').events.click();
  assert.match(asked[0], /takes the place of your answers.*Cancel to save them first/);
  assert.match(at.raw('columns').textContent + at.raw('count').textContent, /1 read, 44 left/);
  at.confirm(() => true);
  await at.raw('example').events.click();
  assert.match(at.raw('exampleNote').textContent, /invented/);
});
test('two prices give the cost of the smaller model, and a prompt helps to get its answers', async () => {
  const at = page();
  at.raw('cost').value = '120';
  for (const [now, small, cost] of [['3', '0.25', '10'], ['2,50', '0.5', ''], ['15', '15', '120'], ['', '1', ''], ['1,200', '12', '1.2'], ['3', '0', '0']]) {
    at.raw('candidateCost').value = '';
    at.raw('priceNow').value = now;
    at.raw('priceSmall').value = small;
    at.raw('useprices').events.click();
    assert.equal(at.raw('candidateCost').value, cost, now + ' ' + small);
  }
  Object.assign(at.raw('cost'), { value: '0.09' });
  Object.assign(at.raw('priceNow'), { value: '10' });
  Object.assign(at.raw('priceSmall'), { value: '0.5' });
  let kept = false;
  at.raw('priceSmall').events.keydown({ key: 'Enter', preventDefault() { kept = true; } });
  assert.deepEqual([at.raw('candidateCost').value, kept], ['0.0045', true]);
  assert.match(at.raw('prompt').textContent, /request, smaller_answer/);
  assert.match(at.raw('prompt').textContent, /as if it was the only one/);
});

test('on a small screen one button lists every page and closes again', () => {
  const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path'), events = {};
  const el = extra => ({ children: [], attributes: {}, events: {}, textContent: '', setAttribute(name, value) { this.attributes[name] = value; }, addEventListener(name, fn) { this.events[name] = fn; }, append(...items) { this.children.push(...items); }, focus() { this.focused = true; }, ...extra });
  const classes = new Set(), link = { firstChild: { textContent: 'Workloads ' } }, nav = el({ querySelector: () => link, before(node) { nav.button = node; } });
  const side = el({ querySelector: name => name === 'nav' ? nav : null, contains: () => false, classList: { add: name => classes.add(name), contains: name => classes.has(name), toggle: (name, on) => { on ? classes.add(name) : classes.delete(name); } } });
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src/ui.js'), 'utf8'), { document: { querySelector: name => name === '.side' ? side : null, createElement: () => el() }, addEventListener(name, fn) { events[name] = fn; }, setTimeout: fn => fn() });
  events.DOMContentLoaded();
  const { button } = nav;
  assert.equal(button.children[0].textContent, 'Workloads');
  button.events.click();
  assert.ok(classes.has('is-open') && button.attributes['aria-expanded'] === 'true');
  events.keydown({ key: 'Escape' });
  assert.ok(!classes.has('is-open') && button.focused);
  button.events.click();
  nav.events.click();
  assert.equal(button.attributes['aria-expanded'], 'false');
});
test('in the example the note names the three answers with a wrong or missing amount and no other', () => {
  const { compare, words } = require('../src/numbers'), start = require('../src/start'), list = require('../src/judge-sample').pairs();
  const named = list.filter(pair => words(compare(start.words(pair.current), start.words(pair.candidate)), 'A', 'B'));
  assert.equal(named.length, 3);
  assert.ok(named.some(pair => /\$4460/.test(pair.candidate.text)));
  // The side that is drawn as A changes from answer to answer, so the note gives no pattern to learn.
  const first = list.filter(pair => start.swapped(pair)).length;
  assert.ok(first > list.length * 0.3 && first < list.length * 0.7, first);
});
