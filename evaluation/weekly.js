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
 * What the page First decision says after a yes, over `weeks` weeks. A reader follows it: 25 answers a week, and at a doubt
 * 25 more in the same week, up to 100. `from` is the rate until the yes, `to` the rate after it. Returns the shares of runs
 * that saw a doubt and that went back, the median week of going back, and the extra answers a week.
 */
function states({ from, to = from, runs = 2000, seed = 9, weeks = 4, perWeek = 25 }) {
  const { decide, policy, sequence, watching } = require('../src/engine'), { stands } = require('../src/watch'), next = random(seed), ends = [];
  let approved = 0, doubts = 0, extra = 0, seen = 0;
  while (approved < runs) {
    let checked = 0, passed = 0;
    while (checked < 300) { checked++; passed += next() < from; if (checked >= 40 && sequence(passed, checked).low >= goal) break; }
    if (checked >= 300) continue;
    approved++;
    const answers = [], switched = { batch: 1 };
    let batch = 1, end = Infinity, doubt = false;
    for (let week = 1; week <= weeks && end === Infinity; week++) {
      const read = n => {
        batch++;
        for (let i = 0; i < n; i++) { const ok = next() < to; checked++; passed += ok; answers.push({ question: batch * 1000 + i, batch, kind: ok ? 'good' : 'rejected' }); }
        const row = { cost: 10, candidateCost: 1, checked, passed, critical: 0 };
        return stands({ ...row, ...decide(row, policy) }, answers, switched);
      };
      let state = read(perWeek);
      seen++;
      for (let more = 0; state === 'closer' && more < watching.most; more += watching.more) { doubt = true; extra += watching.more; state = read(watching.more); }
      if (state === 'back') end = week;
    }
    doubts += doubt || Number.isFinite(end);
    ends.push(end);
  }
  ends.sort((a, b) => a - b);
  const middle = ends[Math.floor(ends.length / 2)];
  return { closer: doubts / runs, back: ends.filter(Number.isFinite).length / runs, middle: Number.isFinite(middle) ? middle : null, extra: extra / seen };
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
  console.log('What the page says after a yes, over 4 and over 26 weeks: a doubt, go back | median week | extra answers a week');
  for (const [from, to] of [[0.99, 0.99], [0.98, 0.98], [0.97, 0.97], [0.95, 0.95], [0.95, 0.88], [0.95, 0.85], [0.95, 0.7], [0.97, 0.85]]) {
    const month = states({ from, to }), half = states({ from, to, weeks: 26 });
    console.log((from * 100 + '% to ' + to * 100 + '%').padEnd(14) + '|' + pct(month.closer) + pct(month.back) + ' |' + pct(half.closer) + pct(half.back) + ' |' + String(half.middle ?? '-').padStart(4) + ' | ' + half.extra.toFixed(1));
  }
}
