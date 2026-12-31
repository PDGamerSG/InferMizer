'use strict';

// After a switch: which rule notices a fall fast and rarely sends a good model back?
// Every rule sees 25 new answers a week, all at once. The start is an approval by the usual rule.
const { decide, policy, recentFailures } = require('../src/engine');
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
/**
 * Two steps: a running sum over the answers since the switch. At the first doubt somebody reads up to `extra` more in the
 * same week, 25 at a time, and only a clear sum sends the model back. `rate(week)` is the share of good answers. With
 * `cluster`, an answer repeats the fate of the one before with this chance. The page's rule of today runs beside it.
 */
function twoSteps({ rate, fall = 1, weeks = 26, runs = 2000, perWeek = 25, cluster = 0, before = 100, doubt = 1.1, height = 5, extra = 100, seed = 7 }) {
  const next = random(seed), ends = { two: [], page: [] };
  let more = 0, seen = 0;
  for (let run = 0; run < runs; run++) {
    const days = [{ date: '2026-01-01', checked: before, passed: Math.round(before * 0.96) }], end = {};
    let sum = 0, last = false;
    for (let week = 1; week <= weeks && !(end.two && end.page); week++) {
      const read = n => { let bad = 0; for (let i = 0; i < n; i++) { if (!(cluster && next() < cluster)) last = next() >= rate(week); bad += last; } return bad; };
      const add = (n, bad) => { sum = Math.max(0, sum + lr(n - bad, bad, 0.85)); }, bad = read(perWeek);
      days.push({ date: new Date(Date.UTC(2026, 0, 1 + 7 * week)).toISOString().slice(0, 10), checked: perWeek, passed: perWeek - bad });
      if (!end.page && recentFailures(days, policy.threshold)) end.page = week;
      if (end.two) continue;
      seen++;
      add(perWeek, bad);
      for (let left = extra; left > 0 && sum >= doubt && sum < height; left -= 25) { more += 25; add(25, read(25)); }
      if (sum >= height) end.two = week;
    }
    for (const name of Object.keys(ends)) ends[name].push(end[name] ?? Infinity);
  }
  // Weeks count from the fall. What came before it was a false alarm.
  const summary = list => { const share = test => list.filter(test).length / list.length, late = list.filter(week => week >= fall).sort((a, b) => a - b), middle = late[Math.floor(late.length / 2)];
    return { all: share(Number.isFinite), false: share(week => week < fall), four: late.filter(week => week < fall + 4).length / Math.max(1, late.length), middle: Number.isFinite(middle) ? middle - fall + 1 : null }; };
  return { two: summary(ends.two), page: summary(ends.page), extra: more / seen };
}
module.exports = { study, twoSteps, rules, candidates };

if (require.main === module) {
  const pct = value => (value * 100).toFixed(0).padStart(4) + '%', names = Object.keys(candidates);
  const steady = [0.95, 0.97, 0.98].map(from => study({ from })), falls = [0.9, 0.88, 0.85, 0.8, 0.7].map(to => study({ to }));
  console.log('rule'.padEnd(16) + '| false: 95% 4w 26w | 97% 4w 26w | 98% 26w | median week and share in 4 weeks at 90%, 88%, 85%, 80%, 70%');
  for (const name of names) console.log(name.padEnd(16) + '|' + pct(steady[0][name].four) + pct(steady[0][name].all) + ' |' + pct(steady[1][name].four) + pct(steady[1][name].all) + ' |' + pct(steady[2][name].all) + ' |' + falls.map(fall => String(fall[name].middle ?? '-').padStart(4) + pct(fall[name].four)).join(' |'));
  console.log('\nTwo steps beside the page of today: went back in 26 weeks, median week after the fall, share within 4 weeks | extra answers a week');
  const show = ({ all, middle, four }) => pct(all) + String(middle ?? '-').padStart(4) + pct(four);
  for (const [name, options] of [['steady 97%', { rate: () => 0.97 }], ['steady 95%', { rate: () => 0.95 }], ['steady 93%', { rate: () => 0.93 }], ['steady 91%', { rate: () => 0.91 }], ['steady 95%, in clusters', { rate: () => 0.95, cluster: 0.3 }],
    ['to 88%', { rate: () => 0.88 }], ['to 85%', { rate: () => 0.85 }], ['to 70%', { rate: () => 0.7 }], ['to 85% after 12 weeks', { rate: week => week > 12 ? 0.85 : 0.96, fall: 13 }], ['one point down a week', { rate: week => 0.96 - 0.01 * week }],
    ['10 a week, steady 95%', { rate: () => 0.95, perWeek: 10 }], ['10 a week, to 85%', { rate: () => 0.85, perWeek: 10 }]]) {
    const { two, page, extra } = twoSteps(options);
    console.log(name.padEnd(26) + '| two steps' + show(two) + ' | page' + show(page) + ' | ' + extra.toFixed(1));
  }
}
