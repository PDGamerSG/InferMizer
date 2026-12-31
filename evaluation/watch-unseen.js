'use strict';

// Does the check after a switch hold on cases it was not chosen on? The cases, the seeds and what we expected are in
// docs/watch-plan.md, written before the first run. The decisions come from the real functions of the page.
const { decide, policy, watching } = require('../src/engine');
const { stands, perWeek: weekly } = require('../src/watch');
const { random } = require('./repeats');

const missed = { miss: 1 / 3 }, alone = { follow: false }, stops = { stop: true };
/** The lines of the plan, in its order. Line n has the seed 4000 + n. */
const lines = [
  [0.9, 0.95, 0.95], [0.9, 0.96, 0.96], [0.9, 0.93, 0.93], [0.9, 0.92, 0.92], [0.9, 0.95, 0.88], [0.9, 0.95, 0.85],
  [0.8, 0.9, 0.9], [0.8, 0.9, 0.88], [0.8, 0.9, 0.85], [0.8, 0.9, 0.7],
  [0.95, 0.975, 0.975], [0.95, 0.96, 0.96], [0.95, 0.975, 0.925], [0.95, 0.975, 0.88], [0.95, 0.975, 0.85],
  ...[['5 a week', { perWeek: 5 }], ['60 a week', { perWeek: 60 }], ['missed weeks', missed], ['nobody follows up', alone], ['stops at the first bad answer', stops],
    ['clusters of 0.2', { cluster: 0.2 }], ['clusters of 0.3', { cluster: 0.3 }], ['clusters of 0.5', { cluster: 0.5 }]].flatMap(([name, options]) => [0.95, 0.88, 0.85].map(to => [0.9, 0.95, to, name, options]))
].map(([goal, from, to, setting = 'as the page says', options = {}], i) => ({ line: i + 1, seed: 4001 + i, goal, from, to, setting, options }));

/**
 * One line. `miss` is the chance that nobody reads in a week. Without `follow` nobody reads more at a doubt. With `stop`
 * the reader ends each table right after its first bad answer. With `cluster` an answer repeats the fate of the one before
 * with this chance.
 */
function unseen({ goal = 0.9, from = 0.95, to = from, seed, runs = 2000, weeks = 26, perWeek = weekly, miss = 0, follow = true, stop = false, cluster = 0 }) {
  const next = random(seed), limits = { ...policy, threshold: goal }, known = new Map(), ends = [];
  const decided = (checked, passed) => { const row = { cost: 10, candidateCost: 1, checked, passed, critical: 0 }; return { ...row, ...decide(row, limits) }; };
  const yes = (checked, passed) => { const key = checked * 10000 + passed; if (!known.has(key)) known.set(key, decided(checked, passed).status === 'Recommend'); return known.get(key); };
  let doubts = 0, extra = 0, seen = 0;
  while (ends.length < runs) {
    let checked = 0, passed = 0, approved = false;
    while (checked < 1000 && !approved) { checked++; passed += next() < from; approved = yes(checked, passed); }
    if (!approved) continue;
    const answers = [], switched = { batch: 1 };
    let batch = 1, end = Infinity, doubt = false, last = next() < to, state = 'holds';
    for (let week = 1; week <= weeks && end === Infinity; week++) {
      let count = 0;
      const read = n => {
        batch++;
        for (let i = 0; i < n; i++) {
          if (!(cluster && next() < cluster)) last = next() < to;
          checked++; passed += last; count++;
          answers.push({ question: batch * 1000 + i, batch, kind: last ? 'good' : 'rejected' });
          if (stop && !last) break;
        }
        state = stands(decided(checked, passed), answers, switched, limits);
        doubt ||= state !== 'holds';
      };
      seen++;
      if (miss && next() < miss) continue;
      read(perWeek);
      const first = count;
      // The page asks for more until the week has its 25 answers and 100 more. Who stops early opens four more tables.
      for (let tables = 0; follow && state === 'closer' && (stop ? tables < watching.most / watching.more : count < weekly + watching.most); tables++) read(watching.more);
      extra += count - first;
      if (state === 'back') end = week;
    }
    doubts += doubt;
    ends.push(end);
  }
  ends.sort((a, b) => a - b);
  const back = ends.filter(Number.isFinite), middle = ends[Math.floor(runs / 2)];
  return { doubt: doubts / runs, four: back.filter(week => week <= 4).length / runs, back: back.length / runs, median: Number.isFinite(middle) ? middle : null,
    mean: back.length ? back.reduce((sum, week) => sum + week, 0) / back.length : null, extra: extra / seen };
}
/**
 * A similar rule, calculated exactly and not simulated. The sum is the bad answers minus 2.3 for each 25 answers, never
 * below zero. From 2 on somebody reads 50 more in the same week, and only after them the alarm can come, from 4 on.
 * Returns the chance of an alarm in 26 weeks, for a steady rate of good answers, and the mean week of the alarm if
 * practically every run has one by then.
 */
function exact(rate) {
  const chances = n => { const list = [rate ** n]; for (let k = 1; k <= n; k++) list.push(list[k - 1] * (n - k + 1) / k * (1 - rate) / rate); return list; };
  const table = chances(25), more = chances(50);
  // Tenths, so that the sums stay whole numbers.
  let open = new Map([[0, 1]]), left = 1, mean = 0;
  for (let week = 1; week <= 26; week++) {
    const next = new Map(), put = (sum, chance) => next.set(sum, (next.get(sum) ?? 0) + chance);
    let alarm = 0;
    for (const [before, chance] of open) table.forEach((one, bad) => {
      const sum = Math.max(0, before + 10 * bad - 23);
      if (sum < 20) put(sum, chance * one);
      else more.forEach((two, worse) => { const then = Math.max(0, sum + 10 * worse - 46); if (then >= 40) alarm += chance * one * two; else put(then, chance * one * two); });
    });
    mean += week * alarm;
    left -= alarm;
    open = next;
  }
  return { half: 1 - left, mean: left < 1e-6 ? mean : null };
}
module.exports = { unseen, lines, exact };

if (require.main === module) {
  const pct = value => (value * 100).toFixed(0) + '%', rate = value => +(value * 100).toFixed(1) + '%';
  console.log('| Line | Goal | Rate at the yes and after | Setting | Doubt | Back in 4 | Back in 26 | Median week | Mean week | Extra |\n|---|---|---|---|---|---|---|---|---|---|');
  for (const { line, seed, goal, from, to, setting, options } of lines) {
    const { doubt, four, back, median, mean, extra } = unseen({ goal, from, to, seed, ...options });
    console.log('| ' + [line, rate(goal), from === to ? rate(from) + ', no change' : rate(from) + ' to ' + rate(to), setting, pct(doubt), pct(four), pct(back), median ?? '', mean?.toFixed(1) ?? '', extra.toFixed(1)].join(' | ') + ' |');
  }
}
