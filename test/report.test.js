const test = require('node:test');
const assert = require('node:assert/strict');
const { markdown } = require('../src/report');
const { analyze } = require('../src/engine');
const { rows } = require('../src/sample');

const list = rows();
const report = (task, options) => markdown(list, analyze(list).workloads.find(item => item.task === task).key, options);

for (const [task, title, plan] of [
  ['Email drafting', 'Switch gradually to Small', true],
  ['Invoice extraction', 'Wait', false],
  ['Campaign briefs', 'Keep testing', false],
  ['Proposal writing', 'Test first', false],
  ['Complex debugging', 'Keep Large', false],
  ['Policy questions', 'Keep Large', false],
  ['Ticket tagging', 'Keep Small', false]
]) test('decision for ' + task, () => {
  const text = report(task);
  assert.equal(text.split('\n')[0], '# ' + task + ': ' + title);
  assert.equal(text.includes('## Gradual plan'), plan);
  assert.ok(!/NaN|undefined|null|Infinity/.test(text));
});
test('figures match the engine', () => {
  const item = analyze(list).workloads.find(x => x.task === 'Email drafting');
  const text = report('Email drafting');
  assert.ok(text.includes('$' + (item.cost / 1e6).toFixed(2)));
  assert.ok(text.includes(item.passed + ' of ' + item.checked + ' (98.3%)'));
  const full = text.match(/^\| 100% \|.*\$([\d.]+)/m)[1];
  assert.ok(Math.abs(full - item.savings / 30 / 1e6) < 0.01);
});
test('the report follows a custom policy and period', () => {
  assert.match(report('Email drafting', { limits:{ threshold:0.98 } }), /^# Email drafting: Keep testing/);
  assert.match(report('Email drafting', { days:7 }), /2026-12-21 to 2026-12-27/);
});
test('labels cannot add Markdown, HTML or table cells', () => {
  const row = { ...list[0], task:'[x](http://a.example) | <b>', employee:'`A`' };
  const text = markdown([row], analyze([row]).workloads[0].key);
  assert.ok(text.includes('\\[x\\]\\(http\\://a.example\\) \\| \\<b\\>'));
  assert.ok(!/(^|[^\\])[<\[`]/m.test(text));
});
test('reject an unknown workload', () => assert.throws(() => markdown(list, 'none')));
