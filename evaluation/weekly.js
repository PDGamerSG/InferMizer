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

/**
 * What the page First decision says after a yes, over four weeks (or `weeks`) with 25 answers each. `from` is the rate until the yes, `to`
 * the rate after it. Returns the shares of runs that saw each state at least once, and `first`: how often "look closer"
 * came before "go back" or together with it.
 */
function states({ from, to = from, runs = 4000, seed = 9, weeks = 4 }) {
  const { decide, policy, sequence } = require('../src/engine'), { stands, newest } = require('../src/watch'), next = random(seed);
  const seen = { less: 0, closer: 0, back: 0 }, order = { early: 0 };
  let approved = 0;
  for (let run = 0; run < runs; run++) {
    let checked = 0, passed = 0;
    while (checked < 300) { checked++; passed += next() < from; if (checked >= 40 && sequence(passed, checked).low >= goal) break; }
    if (checked >= 300) continue;
    approved++;
    const checkDays = [{ date: '2026-11-30', checked, passed }], answers = [], switched = { batch: 1 }, found = {};
    for (let week = 1; week <= weeks; week++) {
      let good = 0;
      for (let i = 0; i < 25; i++) { const ok = next() < to; good += ok; answers.push({ question: week * 100 + i, batch: week + 1, kind: ok ? 'good' : 'rejected' }); }
      checkDays.push({ date: new Date(Date.UTC(2026, 11, week * 7)).toISOString().slice(0, 10), checked: 25, passed: good });
      checked += 25;
      passed += good;
      const row = { cost: 10, candidateCost: 1, checked, passed, critical: 0, checkDays: [...checkDays] }, state = stands({ ...row, ...decide(row, policy) }, answers, switched);
      found[state] ??= week;
      if (state === 'back') { const group = newest(answers, switched); if (group.bad > group.checked * (1 - goal) + 1e-9) found.closer ??= week; break; }
    }
    for (const name of Object.keys(seen)) if (found[name]) seen[name]++;
    if (found.back && found.closer <= found.back) order.early++;
  }
  return { less: seen.less / approved, closer: seen.closer / approved, back: seen.back / approved, first: seen.back ? order.early / seen.back : null };
}

module.exports = { study, states };
if (require.main === module) {
  const pct = value => (value * 100).toFixed(0).padStart(5) + '%';
  for (const height of [2, 3, 4]) {
    console.log('Alarm height ' + height + '. Answers a week | falls to 85%, noticed in 4 weeks: hold, sum | to 70%: hold, sum | false alarm in 26 weeks at 95%: hold, sum | at 98%: hold, sum');
    for (const perWeek of [5, 10, 15, 20, 25, 30, 40, 50]) {
      const cells = [{ after: 0.85, length: 4 }, { after: 0.7, length: 4 }, { length: 26 }, { start: 0.98, length: 26 }].map(options => study({ perWeek, height, runs: 1000, ...options }));
      console.log(String(perWeek).padStart(5) + cells.map(({ hold, sum }) => '  |' + pct(hold) + pct(sum)).join(''));
    }
  }
  console.log('Four weeks after a yes, 25 answers a week: holds with less certainty, look closer, go back, and look closer not later than go back');
  for (const [from, to] of [[0.95, 0.95], [0.97, 0.97], [0.98, 0.98], [0.99, 0.99], [0.95, 0.88], [0.95, 0.85], [0.95, 0.7], [0.97, 0.88], [0.97, 0.85], [0.97, 0.7]]) {
    const { less, closer, back, first } = states({ from, to });
    console.log((from * 100 + '% to ' + to * 100 + '%').padEnd(14) + pct(less) + pct(closer) + pct(back) + (first === null ? '     -' : pct(first)));
  }
  console.log('The same over 26 weeks');
  for (const from of [0.95, 0.97, 0.98, 0.99]) {
    const { less, closer, back } = states({ from, weeks: 26, runs: 2000 });
    console.log((from * 100 + '%').padEnd(14) + pct(less) + pct(closer) + pct(back));
  }
}
