'use strict';

// The main lines of docs/watch-plan.md with few runs. The full table is in docs/benchmark.md.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { unseen, lines, exact } = require('./watch-unseen');

const run = (line, runs = 300) => { const { seed, goal, from, to, options } = lines[line - 1]; return unseen({ goal, from, to, seed, runs, ...options }); };
test('new seeds: a good model stays, and a real fall shows early', () => {
  const steady = run(1), fall = run(6), deep = run(10);
  assert.ok(steady.back < 0.06 && steady.extra < 3, JSON.stringify(steady));
  assert.ok(fall.median === 2 && fall.four > 0.88 && deep.median === 1, JSON.stringify([fall, deep]));
});
test('the weak places stay visible: just above the goal, clusters, and a doubt that nobody follows up', () => {
  const near = run(12), clusters = run(34), alone = run(27);
  assert.ok(near.back > 0.35 && near.back < 0.65, JSON.stringify(near));
  assert.ok(clusters.back > 0.22 && clusters.back < 0.46, JSON.stringify(clusters));
  assert.ok(alone.extra === 0 && alone.median >= 3, JSON.stringify(alone));
});
test('the similar rule, calculated exactly', () => {
  assert.equal((exact(0.95).half * 100).toFixed(1), '1.5');
  assert.equal(exact(0.85).mean.toFixed(2), '2.55');
});
test('the program, the plan and the results have the same lines', () => {
  const rows = name => fs.readFileSync(path.join(__dirname, '../docs', name), 'utf8').split('\n').filter(row => /^\| \d+ \| \d+% \|/.test(row) && row.split('|').length > 10).map(row => row.split('|').slice(1, 5).map(cell => cell.trim()));
  const plan = rows('watch-plan.md'), rate = value => +(value * 100).toFixed(1) + '%';
  assert.equal(plan.length, 39);
  assert.deepEqual(rows('benchmark.md'), plan);
  for (const [i, { line, seed, goal, from, to, setting }] of lines.entries()) {
    assert.deepEqual([String(line), rate(goal), setting], [plan[i][0], plan[i][1], plan[i][3]]);
    assert.ok(seed === 4000 + line && plan[i][2].startsWith(from === to ? rate(from) + ', no change' : rate(from) + ' to ' + rate(to)), plan[i][2]);
  }
});
