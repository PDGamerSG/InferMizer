'use strict';

// After a switch: which rule notices a fall fast and rarely sends a good model back?
// Every rule sees 25 new answers a week, all at once. The start is an approval by the usual rule.
const { decide, policy } = require('../src/engine');
const { random } = require('./repeats');

const lr = (good, bad, to, from = 0.95) => good * Math.log(to / from) + bad * Math.log((1 - to) / (1 - from));
// Each rule gets the answers since the switch by week, [good, bad], and the decision over all checks. True means go back.
const rules = {
  today: () => ({ result }) => result.status !== 'Recommend',
  page: () => ({ result }) => Boolean(result.hold) || result.high < policy.threshold,
  // The newest answers alone: more than `share` bad among the newest `size` since the switch.
  window: (size, share) => ({ weeks }) => { let n = 0, bad = 0; for (let i = weeks.length - 1; i >= 0 && n < size; i--) { n += weeks[i][0] + weeks[i][1]; bad += weeks[i][1]; } return n >= size && bad / n > share; },
  // A running sum of the evidence for `to` against 95%. It never goes below zero, so a long good time hides nothing.
  sum: (height, to = 0.85) => { let sum = 0; return ({ week: [good, bad] }) => { sum = Math.max(0, sum + lr(good, bad, to)); return sum >= height; }; },
  // The same with an average over possible falls. Every week can be the start of a fall (Shiryaev and Roberts).
  start: (limit, falls = [0.88, 0.85, 0.8, 0.7]) => { const sums = falls.map(() => 0); return ({ week: [good, bad] }) => { falls.forEach((to, i) => { sums[i] = (sums[i] + 1) * Math.exp(lr(good, bad, to)); }); return sums.reduce((a, b) => a + b, 0) / falls.length >= limit; }; }
};
const candidates = { 'today': () => rules.today(), 'page': () => rules.page(), '50, over 12%': () => rules.window(50, 0.12), '50, over 14%': () => rules.window(50, 0.14), '25, over 16%': () => rules.window(25, 0.16),
  'sum 2': () => rules.sum(2), 'sum 2.5': () => rules.sum(2.5), 'sum 3': () => rules.sum(3), 'sum 3.5': () => rules.sum(3.5), 'sum 2.5 for 88%': () => rules.sum(2.5, 0.88),
  'start 20': () => rules.start(20), 'start 50': () => rules.start(50), 'start 100': () => rules.start(100) };

function study({ from = 0.95, to = from, weeks = 26, runs = 2000, seed = 5, perWeek = 25, names = Object.keys(candidates) }) {
  const next = random(seed), found = Object.fromEntries(names.map(name => [name, []]));
  for (let run = 0; run < runs;) {
    let checked = 0, passed = 0, yes = false;
    const row = days => ({ cost: 10, candidateCost: 1, checked, passed, critical: 0, checkDays: days });
    while (checked < 300 && !yes) { checked++; passed += next() < from; if (checked >= policy.minimum) yes = decide(row([{ date: '2026-01-01', checked, passed }])).status === 'Recommend'; }
    if (!yes) continue;
    run++;
    const days = [{ date: '2026-01-01', checked, passed }], since = [], first = {}, open = Object.fromEntries(names.map(name => [name, candidates[name]()]));
    for (let week = 1; week <= weeks && names.some(name => !first[name]); week++) {
      let good = 0;
      for (let i = 0; i < perWeek; i++) good += next() < to;
      checked += perWeek;
      passed += good;
      since.push([good, perWeek - good]);
      days.push({ date: new Date(Date.UTC(2026, 0, 1 + week * 7)).toISOString().slice(0, 10), checked: perWeek, passed: good });
      const data = { result: decide(row([...days])), weeks: since, week: since.at(-1) };
      for (const name of names) if (!first[name] && open[name](data)) first[name] = week;
    }
    for (const name of names) found[name].push(first[name] ?? Infinity);
  }
  return Object.fromEntries(names.map(name => { const list = found[name].sort((a, b) => a - b), share = n => list.filter(week => week <= n).length / list.length, middle = list[Math.floor(list.length / 2)];
    return [name, { two: share(2), four: share(4), all: share(weeks), middle: Number.isFinite(middle) ? middle : null }]; }));
}
module.exports = { study, rules, candidates };

if (require.main === module) {
  const pct = value => (value * 100).toFixed(0).padStart(4) + '%', names = Object.keys(candidates);
  const steady = [0.95, 0.97, 0.98].map(from => study({ from })), falls = [0.9, 0.88, 0.85, 0.8, 0.7].map(to => study({ to }));
  console.log('rule'.padEnd(16) + '| false: 95% 4w 26w | 97% 4w 26w | 98% 26w | median week and share in 4 weeks at 90%, 88%, 85%, 80%, 70%');
  for (const name of names) console.log(name.padEnd(16) + '|' + pct(steady[0][name].four) + pct(steady[0][name].all) + ' |' + pct(steady[1][name].four) + pct(steady[1][name].all) + ' |' + pct(steady[2][name].all) + ' |' + falls.map(fall => String(fall[name].middle ?? '-').padStart(4) + pct(fall[name].four)).join(' |'));
}
