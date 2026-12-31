const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const judge = require('../src/judge');
const { grade } = require('../judge/run');
const { pairs } = require('../src/judge-sample');

// Run the page scripts in order. Keep the text and events of each element, without a browser.
function page() {
  const read = name => readFileSync(join(__dirname, '..', name), 'utf8');
  const node = () => ({
    children:[], textContent:'', events:{}, setAttribute() {}, querySelectorAll() { return []; },
    addEventListener(name, fn) { this.events[name] = fn; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    get text() { return this.textContent + this.children.map(item => item.text ?? item).join(' '); }
  });
  const html = read('judge.html');
  const ids = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => [id, node()]));
  const get = id => ids.get(id);
  const saved = [];
  const context = vm.createContext({ document:{ getElementById:get, createElement:() => Object.assign(node(), { click() {} }) },
    addEventListener() {}, crypto, TextEncoder, Blob, URL:{ createObjectURL(blob) { saved.push(blob); } }, setTimeout() {} });
  for (const [, script] of html.matchAll(/<script src="([^"]+)"/g)) vm.runInContext(read(script), context);
  const open = (...files) => get('files').events.change({ target:{ files:files.map(text => ({ text:async () => text })) } });
  return { get, open, saved, choose:() => get('choices').events.click({ target:{ dataset:{ choice:'same' } } }) };
}

test('G: no judge results before a choice or after undo, even for a single pair', async () => {
  const { get, open, choose, saved } = page();
  assert.equal(get('results').text, '');
  const rule = { task:'Triage', criteria:[{ name:'Queue', description:'Choose <billing> safely.', required:true }], critical:['Lost report'], tolerance:1 };
  const rubrics = await judge.parseRubrics(JSON.stringify([rule]));
  const input = { ...pairs()[0], task:'Triage' };
  let graded;
  await grade([input], async () => ({ text:JSON.stringify({ reason:'Hidden verdict', score_a:9, score_b:9,
    critical_a:false, critical_b:false, criteria:[{ a:false, b:false }] }) }), { model:'grader', rubrics, save:p => { graded = p; } });
  const file = JSON.stringify(graded);
  const blind = () => {
    assert.match(get('rubric').text, /Queue.*required.*Choose <billing> safely.*Lost report/i);
    for (const id of ['feedback', 'checks', 'results', 'misses', 'counts']) assert.equal(get(id).text, '', id);
    assert.equal(get('saveUsage').disabled, true);
  };
  await open(file);
  blind();
  choose();
  assert.match(get('feedback').text, /A missed.*Queue.*B missed.*Queue/);
  assert.match(get('checks').text, /Triage-.*Agreement with a person/);
  get('saveLabels').events.click();
  assert.equal(JSON.parse(await saved[0].text()).rubric, graded.judge.rubric);
  get('undo').events.click();
  blind();
  await open(file, JSON.stringify({ id:graded.id, choice:'same', rubric:'old' }));
  blind();
});

test('download uses the checks of each rubric and never includes an unchecked task', async () => {
  const { get, open, saved } = page();
  const rules = ['Triage', 'Notes'].map(task => ({ task, criteria:[{ name:'Complete', description:'Include all details.', required:true }], critical:[], tolerance:1 }));
  const rubrics = await judge.parseRubrics(JSON.stringify(rules));
  const grades = [];
  // One Triage answer carries a critical warning, leaving 30 joint accepts.
  const input = pairs().slice(0, 61).map((p, i) => ({ ...p, task:rules[i % 2].task }));
  const answer = { reason:'Accepted', score_a:9, score_b:9, critical_a:false, critical_b:false, criteria:[{ a:true, b:true }] };
  await grade(input, async () => ({ text:JSON.stringify(answer) }), { model:'grader', rubrics, save:p => grades.push(p) });
  const lines = items => items.map(item => JSON.stringify(item)).join('\n');
  const labels = grades.filter(p => p.task === 'Triage' || Number(p.id.slice(7)) <= 10)
    .map(p => ({ id:p.id, choice:'same', rubric:p.judge.rubric }));
  await open(lines(grades), lines(labels));
  assert.match(get('checks').text, /Triage-.*Use with care/);
  assert.match(get('checks').text, /Notes-.*Not checked yet.*5 of 30/);
  assert.equal(get('saveUsage').disabled, false);
  get('saveUsage').events.click();
  const rows = require('../src/usage').parse(await saved[0].text());
  assert.deepEqual(rows.map(row => [row.task, row.checked]), [['Triage', 31]]);
});

test('repeated labels cannot leave an answer visible after undo', async () => {
  const { get, open } = page();
  const label = JSON.stringify({ id:'sample-1', choice:'same' });
  await open(label + '\n' + label);
  assert.match(get('source').text, /repeats/i);
  assert.equal(get('counts').text, '');
});
