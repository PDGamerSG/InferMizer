const test = require('node:test');
const assert = require('node:assert/strict');
const { notice, list: entriesOf, read } = require('../src/retirements');
const { analyze, policy: base } = require('../src/engine');
const { detectAll } = require('../src/drift');
const { list, actions, verdict, advice, setupLink } = require('../src/workloads');
const { markdown } = require('../src/report');

const today = '2026-12-31';
const rows = (current, candidate, passed = 100) => [{ date: '2026-12-20', employee: 'Ana', team: 'Support', task: 'Triage', current, candidate,
  requests: 1000, cost: 50e6, candidateCost: 5e6, checked: 100, passed, critical: 0 }];
const entry = (...models) => { const data = require('./checked')(rows(...models)); return list(analyze(data), base, detectAll(data), today)[0]; };

test('the list is well formed and names each model once', () => {
  const ids = entriesOf.flatMap(([, , names]) => names.split(' '));
  assert.equal(new Set(ids).size, ids.length);
  for (const [vendor, date, , to, kind] of entriesOf) {
    assert.ok(['openai', 'google'].includes(vendor) && (/^\d{4}-\d\d-\d\d$/.test(date) || kind === 'rerouted') && !/\s/.test(to));
    assert.ok(!notice(to, today)?.past, to + ' is suggested but already gone');
  }
  assert.ok(Date.parse(read));
});
test('finds a model with a provider prefix, capitals or fine-tuning, and nothing similar', () => {
  for (const name of ['gpt-4.1', 'GPT-4.1', 'openai/gpt-4.1', 'ft:gpt-4.1:team::x1']) assert.equal(notice(name, today)?.date, '2027-01-14', name);
  for (const name of ['gpt-4.1-custom', 'gpt-6-luna', 'Large', '', 'constructor', '__proto__']) assert.equal(notice(name, today), null, name);
});
test('says what happens before, on and after the last day', () => {
  assert.match(notice('gpt-4.1', today).text, /^OpenAI stops gpt-4\.1 on 14 January 2027, in 14 days\. It suggests gpt-6-luna\.$/);
  assert.match(notice('gpt-4.1', '2027-01-13').text, /in 1 day\./);
  assert.match(notice('gpt-4.1', '2027-01-14').text, /, today\./);
  assert.match(notice('gpt-4.1', '2027-01-15').text, /^OpenAI stopped gpt-4\.1 on/);
  assert.equal(notice('gpt-5.1', today).urgent, false);
  assert.equal(notice('gpt-5.1', '2027-01-02').urgent, true);
  assert.match(notice('gemini-3.1-flash-lite', today).text, /at the earliest/);
  assert.match(notice('gemini-2.5-pro', today).text, /sends requests for gemini-2\.5-pro to gemini-3\.8-flash since 1 December 2026/);
  assert.match(notice('gemini-3.7-flash', today).text, /to gemini-3\.8-flash\. Earlier/);
});
test('an old list says so', () => {
  assert.doesNotMatch(notice('gpt-4.1', today).note, /out of date/);
  assert.match(notice('gpt-4.1', '2027-03-15').note, /out of date/);
});
test('a current model that ends comes first in the next steps', () => {
  const [first, second] = actions([entry('gpt-4.1', 'small')]);
  assert.equal(first.title, 'Replace gpt-4.1 in Triage');
  assert.match(first.reason, /14 January 2027/);
  assert.match(second.title, /^Start with/);
});
test('a candidate that ends is never a step to start, whatever its evidence says', () => {
  const ending = entry('large', 'gpt-4.1-mini');
  assert.deepEqual([ending.item.status, ending.item.savings], ['Model ending', 0]);
  assert.deepEqual(actions([ending]).map(step => step.title), ['Choose another candidate for Triage']);
  assert.equal(verdict(ending), 'Choose another candidate.');
  assert.match(advice(ending, base), /Test gpt-6-luna/);
  assert.equal(setupLink(ending), null);
  const report = markdown(rows('large', 'gpt-4.1-mini'), ending.item.key, { today });
  assert.match(report, /^# Triage: Choose another candidate/);
  assert.match(report, /## Models that end\n\n- OpenAI stops/);
  assert.doesNotMatch(report, /## Gradual plan/);
});
test('a failed candidate does not keep a current model that ends', () => {
  const failed = entry('gpt-4.1', 'small', 60);
  assert.equal(verdict(failed), 'Test another candidate.');
  assert.match(advice(failed, base), /current model ends/);
});
test('the workspace loads its scripts in an order that works', () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const root = path.join(__dirname, '..'), context = vm.createContext({ URLSearchParams, matchMedia: () => ({}) });
  const files = [...fs.readFileSync(path.join(root, 'app.html'), 'utf8').matchAll(/<script src="(src\/[^"]+)"/g)].map(match => match[1]);
  assert.equal(files.at(-1), 'src/app.js');
  for (const file of files.slice(0, -1)) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  assert.equal(vm.runInContext("InferReport.markdown(InferSample.rows(), InferEngine.analyze(InferSample.rows()).workloads[0].key).slice(0, 2)", context), '# ');
});
