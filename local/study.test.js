'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { build } = require('./office');
const { study, decide, table } = require('./study');
const { readTasks } = require('./run');
const { requestKey } = require('../src/compare');

const file = readFileSync(require.resolve('./tasks/office-work.jsonl'), 'utf8');

test('the task file is what the program writes, and every request is its own unit', () => {
  const tasks = readTasks(file);
  assert.deepEqual(tasks, build());
  for (const name of new Set(tasks.map(item => item.task))) {
    const list = tasks.filter(item => item.task === name);
    assert.equal(list.length, 150);
    assert.equal(new Set(list.map(item => requestKey([{ role: 'user', content: item.prompt }]))).size, 150);
  }
});
test('the right answers follow from the texts', () => {
  for (const { task, prompt, expected, critical } of build()) {
    if (task === 'Invoice amounts') {
      const total = Math.round(Number(/Total: \$([\d.]+)/.exec(prompt)[1]) * 100), deposit = Math.round(Number(/deposit[^$]*\$(\d+\.\d\d)/i.exec(prompt)?.[1] ?? 0) * 100);
      assert.equal(Math.round(Number(expected.amount) * 100), total - deposit);
      assert.equal(critical, deposit > 0);
    } else if (task === 'Meeting times') {
      const last = [...prompt.matchAll(/(Monday|Tuesday|Wednesday|Thursday|Friday) at (\d+):00/g)].at(-1);
      assert.deepEqual(expected, { day: last[1], time: last[2].padStart(2, '0') + ':00' });
    } else {
      const story = prompt.split('writes: ')[1], days = Number(/(\d+) days ago/.exec(story)[1]);
      const rule = /broken\.|damaged|cracked/.test(story.replace('seal is broken', '')) ? 'refund' : days > 30 ? 'refuse' : /opened the package|tried it once|seal is broken/.test(story) ? 'exchange' : /present|gave it to me|as a gift/.test(story) ? 'voucher' : 'refund';
      assert.equal(expected.decision, rule, story);
    }
  }
});
test('two models share the 5%, and a wrong critical answer blocks', async () => {
  const tasks = build().filter(item => item.task !== 'Meeting times');
  const right = item => JSON.stringify(item.expected);
  const ask = async (model, item) => ({ text: !item.expected ? 'OK' : model === 'bad' && item.critical ? '{}' : right(item), input: 100, output: 10, loading: 0, milliseconds: 5 });
  const result = await study(tasks, ['good', 'bad'], { ask, power: async () => 40, print: () => {} });
  const rows = decide(result), of = (model, task) => rows.find(row => row.model === model && row.task === task);
  assert.equal(of('good', 'Invoice amounts').status, 'Recommend');
  assert.equal(of('bad', 'Invoice amounts').status, 'Critical failure');
  assert.ok(of('good', 'Invoice amounts').bound < require('../src/engine').lowerBound(150, 150), 'half of the 5% each');
  assert.equal(result.results[1].answers.filter(answer => !answer.right).length, tasks.filter(item => item.critical).length);
  assert.match(table(result), /\| Invoice amounts \| bad \| 108 of 150 \| 42 \|/);
});
