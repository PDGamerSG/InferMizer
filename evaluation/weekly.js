'use strict';

// After a switch somebody reads a few new answers each week. How many are needed to notice a fall?
const { recentFailures } = require('../src/engine');
const { random } = require('./repeats');

const goal = 0.9;
/**
 * Two ways to raise an alarm at the end of a week.
 * hold: the rule of the workspace. The newest answers, 100 or more, hold more bad ones than the goal allows,
 *       or a smaller group proves a rate under the goal.
 * sum:  a running sum. A bad answer adds more than a good one takes away, and it never goes below zero. It is built to
 *       tell 95% from 85% and has one number to set, the height of the alarm.
 */
const step = { bad: Math.log(0.15 / 0.05), good: Math.log(0.85 / 0.95) };
function weeks({ before = 100, perWeek, rates, height, next, start }) {
  const count = (n, rate) => { let bad = 0; for (let i = 0; i < n; i++) bad += next() >= rate; return bad; };
  const days = [{ date: '2026-01-01', checked: before, passed: before - count(before, start) }], first = {};
  let sum = 0;
  for (const [i, rate] of rates.entries()) {
    const bad = count(perWeek, rate);
    days.push({ date: new Date(Date.UTC(2026, 0, 8 + 7 * i)).toISOString().slice(0, 10), checked: perWeek, passed: perWeek - bad });
    // The order inside a week does not matter to a reader who looks once a week.
    sum = Math.max(0, sum + bad * step.bad + (perWeek - bad) * step.good);
    if (first.hold === undefined && recentFailures(days, goal)) first.hold = i + 1;
    if (first.sum === undefined && sum >= height) first.sum = i + 1;
    if (first.hold !== undefined && first.sum !== undefined) break;
  }
  return first;
}

/** Shares of runs with an alarm within `length` weeks after the switch. `after` is the rate from the first week on. */
function study({ perWeek, start = 0.95, after = start, length, height = 3, runs = 2000, seed = 3 }) {
  const next = random(seed), found = { hold: 0, sum: 0 };
  for (let run = 0; run < runs; run++) {
    const first = weeks({ perWeek, rates: Array(length).fill(after), height, next, start });
    for (const name of Object.keys(found)) if (first[name] !== undefined) found[name] += 1 / runs;
  }
  return found;
}

module.exports = { study };
if (require.main === module) {
  const pct = value => (value * 100).toFixed(0).padStart(5) + '%';
  for (const height of [2, 3, 4]) {
    console.log('Alarm height ' + height + '. Answers a week | falls to 85%, noticed in 4 weeks: hold, sum | to 70%: hold, sum | false alarm in 26 weeks at 95%: hold, sum | at 98%: hold, sum');
    for (const perWeek of [5, 10, 15, 20, 25, 30, 40, 50]) {
      const cells = [{ after: 0.85, length: 4 }, { after: 0.7, length: 4 }, { length: 26 }, { start: 0.98, length: 26 }].map(options => study({ perWeek, height, runs: 1000, ...options }));
      console.log(String(perWeek).padStart(5) + cells.map(({ hold, sum }) => '  |' + pct(hold) + pct(sum)).join(''));
    }
  }
}
