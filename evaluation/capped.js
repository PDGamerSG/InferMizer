'use strict';

// How few checks can be enough? The rule in use beside an exact table with a fixed end.
// The table spends the 5% over at most `cap` checks. It is stronger, but nobody may go on after the end.
const { sequence } = require('../src/engine');
const { random } = require('./repeats');

/** The most failures that still approve after n checks, for n from 1 to `cap`. -1 means no approval yet. */
function table(goal, cap, alpha = 0.05) {
  const most = [];
  let left = [1], spent = 0; // left[f]: chance of f failures without an approval so far, at a rate exactly at the goal.
  for (let n = 1; n <= cap; n++) {
    left = Array.from({ length: left.length + 1 }, (_, f) => (left[f] ?? 0) * goal + (left[f - 1] ?? 0) * (1 - goal));
    const budget = alpha * Math.sqrt(n / cap);
    let f = 0;
    while (f < left.length && spent + left[f] <= budget) { spent += left[f]; left[f++] = 0; }
    most.push(f - 1);
  }
  return most;
}

const inUse = goal => {
  const known = new Map();
  return (n, bad) => { const key = n + '/' + bad; if (!known.has(key)) known.set(key, n >= 40 && sequence(n - bad, n).low >= goal); return known.get(key); };
};

/** Shares of approvals and the average number of checks until one, with a look after every check. */
function study({ rate, goal = 0.9, cap = 200, runs = 4000, seed = 5 }) {
  const next = random(seed), most = table(goal, cap), now = inUse(goal), found = { inUse: { yes: 0, checks: 0 }, capped: { yes: 0, checks: 0 } };
  for (let run = 0; run < runs; run++) {
    const done = {};
    for (let n = 1, bad = 0; n <= cap && !(done.inUse && done.capped); n++) {
      bad += next() >= rate;
      for (const [name, yes] of [['inUse', now(n, bad)], ['capped', bad <= most[n - 1]]]) if (yes && !done[name]) { done[name] = true; found[name].yes++; found[name].checks += n; }
    }
  }
  return Object.fromEntries(Object.entries(found).map(([name, { yes, checks }]) => [name, { approved: yes / runs, checks: yes ? checks / yes : null }]));
}

if (require.main === module) {
  const show = ({ approved, checks }) => ((approved * 100).toFixed(1) + '%').padStart(8) + (checks === null ? '-' : checks.toFixed(0)).padStart(8);
  console.log('Goal 90%, at most 200 checks'.padEnd(34) + 'In use, checks'.padStart(16) + 'Fixed end, checks'.padStart(20));
  for (const rate of [0.88, 0.899, 0.95, 0.98, 1]) { const { inUse: a, capped: b } = study({ rate }); console.log(('Right ' + rate * 100 + '%').padEnd(34) + show(a) + show(b).padStart(20)); }
  const first = (goal, cap) => { const most = table(goal, cap); return [0, 1, 2, 3].map(f => most.findIndex(allowed => allowed >= f) + 1 || '-').join(', '); };
  console.log('Fixed end: checks for 0, 1, 2 and 3 failures. Goal 90%, 200 checks: ' + first(0.9, 200) + '. Goal 80%, 40 checks: ' + first(0.8, 40));
  const now = inUse(0.9), need = bad => { let n = 40; while (!now(n, bad)) n++; return n; };
  console.log('In use: ' + [0, 1, 2, 3].map(need).join(', '));
}
module.exports = { table, study };
