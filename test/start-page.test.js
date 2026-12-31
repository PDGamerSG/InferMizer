'use strict';

// The page start.html without a browser: its scripts run in order on simple elements.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function page() {
  const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8'), html = read('start.html'), ids = new Map(), saved = [];
  let focused = '';
  const node = id => ({ id, children: [], textContent: '', value: '', events: {}, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; },
    addEventListener(name, fn) { this.events[name] = fn; }, focus() { focused = id; }, click() {}, after() {},
    append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; },
    get text() { return this.textContent + this.children.map(item => item.text ?? item).join(' '); } });
  for (const [, id] of html.matchAll(/ id="([^"]+)"/g)) ids.set(id, Object.assign(node(id), { name: id }));
  const get = id => { assert.ok(ids.has(id), 'no element ' + id); return ids.get(id); };
  const context = vm.createContext({ document: { getElementById: get, createElement: () => node('') }, addEventListener() {}, TextEncoder, URLSearchParams, setTimeout() {},
    Blob: class { constructor(parts) { saved.push(parts.join('')); } }, URL: { createObjectURL() {}, revokeObjectURL() {} } });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  return { get, saved, focused: () => focused, choose: choice => get('choices').events.click({ target: { dataset: { choice } } }),
    enter: values => { for (const [id, value] of Object.entries(values)) get(id).value = value; return get('typed').events.submit({ preventDefault() {} }); },
    open: (id, text) => get(id).events.change({ target: { files: [{ size: text.length, text: async () => text }] } }) };
}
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
  assert.equal(get('count').textContent, '48 read, 12 left');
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
  button('Download the report').events.click();
  assert.match(saved.at(-1), /Tried before for this task: Small\./);
  await enter(values);
  assert.match(get('decision').text, /serious mistake/, 'the first try is still there');
});

test('the report names the rejected answers and cannot be broken by their text', async () => {
  const { get, saved, choose, enter, open } = page();
  await enter(values);
  await open('answers', 'request,current_answer,smaller_answer\n"# Hi <b>you</b>","Yes","No | *never*"');
  choose(get('a').textContent.startsWith('No') ? 'b' : 'a');
  const find = item => item?.children?.reduce((found, child) => found ?? (child?.text === 'Download the report' ? child : find(child)), undefined);
  find(get('next')).events.click();
  assert.match(saved.at(-1), /Rejected answers of Small \(1\)/);
  assert.match(saved.at(-1), /> \\# Hi &lt;b&gt;you&lt;\/b&gt;/);
  assert.match(saved.at(-1), /No \\\| \\\*never\\\*/);
});
