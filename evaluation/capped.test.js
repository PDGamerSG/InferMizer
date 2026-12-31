'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { table, study } = require('./capped');

test('the table with a fixed end keeps its limit exactly', () => {
  // Add up every path that ends in an approval at a rate exactly at the goal.
  for (const [goal, cap] of [[0.9, 200], [0.8, 40]]) {
    const most = table(goal, cap);
    let open = new Map([[0, 1]]), approved = 0;
    for (let n = 1; n <= cap; n++) {
      const next = new Map();
      for (const [bad, share] of open) for (const [f, p] of [[bad, goal], [bad + 1, 1 - goal]]) next.set(f, (next.get(f) ?? 0) + share * p);
      for (const [bad, share] of next) if (bad <= most[n - 1]) { approved += share; next.delete(bad); }
      open = next;
    }
    assert.ok(approved <= 0.05 && approved > 0.04, approved);
  }
});
test('it saves only a few checks for a very good model', () => {
  const { inUse, capped } = study({ rate: 1, runs: 5 });
  assert.deepEqual([inUse.checks, capped.checks], [40, 37]);
});
