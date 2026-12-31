'use strict';

// A switch runs. Each week somebody adds 25 checked answers. When should the gateway go back?
// today:  as soon as all checks together no longer prove the goal.
// pause:  only on a proven fall: more than 10% bad among the newest 100, or a rate that is proven to be under the goal.
//         Until then the share stays as it is.
const { decide, policy } = require('../src/engine');
const { random } = require('./repeats');

function compare({ from = 0.95, to, weeks, runs = 3000, seed = 5, perWeek = 25 }) {
  const next = random(seed), found = { today: [], pause: [] };
  let approved = 0;
  while (approved < runs) {
    let checked = 0, passed = 0, yes = false;
    const row = days => ({ cost: 10, candidateCost: 1, checked, passed, critical: 0, checkDays: days });
    while (checked < 300 && !yes) { checked++; passed += next() < from; if (checked >= policy.minimum) yes = decide(row([{ date: '2026-01-01', checked, passed }])).status === 'Recommend'; }
    if (!yes) continue;
    approved++;
    const days = [{ date: '2026-01-01', checked, passed }], first = {};
    for (let week = 1; week <= weeks && !(first.today && first.pause); week++) {
      let good = 0;
      for (let i = 0; i < perWeek; i++) good += next() < to;
      checked += perWeek;
      passed += good;
      days.push({ date: new Date(Date.UTC(2026, 0, 1 + week * 7)).toISOString().slice(0, 10), checked: perWeek, passed: good });
      const result = decide(row([...days]));
      if (result.status !== 'Recommend') first.today ??= week;
      if (result.hold || result.high < policy.threshold) first.pause ??= week;
    }
    for (const name of Object.keys(found)) found[name].push(first[name] ?? Infinity);
  }
  // `ended` is the share of runs that went back. `middle` is the median week, or null if fewer than half went back.
  const summary = list => { const sorted = list.toSorted((a, b) => a - b), middle = sorted[Math.floor(sorted.length / 2)]; return { ended: list.filter(Number.isFinite).length / list.length, middle: Number.isFinite(middle) ? middle : null, four: list.filter(week => week <= 4).length / list.length, eight: list.filter(week => week <= 8).length / list.length }; };
  return { today: summary(found.today), pause: summary(found.pause) };
}
module.exports = { compare };

if (require.main === module) {
  const pct = value => (value * 100).toFixed(0).padStart(4) + '%', cells = ({ four, eight, ended, middle }) => pct(four) + pct(eight) + pct(ended) + String(middle ?? '-').padStart(5);
  console.log('Went back within 4, 8 and 26 weeks, and the median week\nrate before and after | today | pause');
  for (const [from, to] of [[0.95, 0.95], [0.97, 0.97], [0.98, 0.98], [0.95, 0.88], [0.95, 0.85], [0.95, 0.7], [0.97, 0.88], [0.97, 0.85], [0.97, 0.7]]) {
    const { today, pause } = compare({ from, to, weeks: 26 });
    console.log((from * 100 + '% to ' + to * 100 + '%').padEnd(14) + '|' + cells(today) + '  |' + cells(pause));
  }
}
