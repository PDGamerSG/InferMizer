'use strict';

// The rule in src/checks.md, with a sample file for each kind of evidence that daily totals lose.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const folder = path.join(__dirname, 'checks'), index = JSON.parse(fs.readFileSync(path.join(folder, 'index.json'), 'utf8'));
const text = name => fs.readFileSync(path.join(folder, name + '.jsonl'), 'utf8');
// `parse` reads a file and `decide` answers for each task and candidate, whoever calls it.
const status = (...files) => { const checks = require('../src/checks'); return checks.decide(checks.parse(files.join(''))).find(item => item.candidate === 'small').status; };
const expect = (found, wanted, about) => wanted.startsWith('not ') ? assert.notEqual(found, wanted.slice(4), about) : assert.equal(found, wanted, about);

for (const [name, { expected, about }] of Object.entries(index)) test('check records: ' + about, () => {
  const all = text(name), lines = all.trim().split('\n');
  const whole = status(all);
  expect(whole, expected, about);
  assert.equal(status([...lines].reverse().join('\n') + '\n'), whole, 'another order');
  assert.equal(status(all, all), whole, 'the same file twice');
  const half = part => lines.filter((_, i) => i % 2 === part).join('\n') + '\n';
  assert.equal(status(half(1), half(0)), whole, 'two files');
});

test('a wrong record stops the file, names the line and does not repeat it', () => {
  const { parse } = require('../src/checks'), [first, good] = text('good').split('\n');
  for (const change of [{ v: 2 }, { type: 'secret-type' }, { outcome: 'maybe' }, { date: '2026-02-30' }, { id: 'secret' }, { sure: 'yes' }, { costMicros: -1 }, { task: '' }]) {
    const line = JSON.stringify({ ...JSON.parse(good), ...change });
    assert.throws(() => parse(first + '\n' + line + '\n'), error => /line 2/i.test(error.message) && !/secret|maybe|2026-02-30/.test(error.message), JSON.stringify(change));
  }
});

test('only the engine decides, and only one file reads check records', () => {
  const root = path.join(__dirname, '..'), files = ['src', 'judge', 'replay', 'local', 'evaluation', 'server'].flatMap(dir => fs.readdirSync(path.join(root, dir)).filter(name => name.endsWith('.js') && !name.endsWith('.test.js')).map(name => dir + '/' + name));
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  // Programs that study rules, or draw a curve, may calculate. The live page previews other policies for the demo.
  // None of them approves a model.
  const calculate = ['src/engine.js', 'src/checks.js', 'src/charts.js', 'src/landing.js', 'src/scene.js', 'src/parity.js', 'src/live.js', 'evaluation/benchmark.js', 'evaluation/several.js', 'evaluation/capped.js', 'evaluation/weaker.js', 'evaluation/monitor.js', 'evaluation/weekly.js', 'evaluation/watch-unseen.js', 'evaluation/hold.js', 'evaluation/repeats.js', 'evaluation/replay.js', 'evaluation/coderoute.js'];
  for (const name of files) {
    // The engine's functions, called directly or taken from it. `workloads.js` has a text function with the same name.
    if (!calculate.includes(name)) assert.doesNotMatch(read(name), /\b([eE]ngine|InferEngine)\.(sequence|verdict)\(|\{[^{}]*\b(sequence|verdict)\b[^{}]*\}\s*=\s*(inPage \? )?(InferEngine|require\('[./a-z]*engine'\))/, name + ' decides for itself. See src/checks.md');
    if (name !== 'src/checks.js') assert.doesNotMatch(read(name), /type\s*===?\s*'check'/, name + ' reads check records. See src/checks.md');
  }
});
