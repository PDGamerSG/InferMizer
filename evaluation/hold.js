'use strict';

// How often recent failures put a good model on hold, how long, and what the hold notices when a model
// really falls. It uses the engine's own decision and changes nothing. All results are simulated.
const { decide, sequence } = require('../src/engine');
const { detect } = require('../src/drift');

function random(seed) {
  let state = seed;
  return () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
}
const date = day => new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10);

// Two other rules for comparison. The product does not use them alone.
function clearlyUnder({ checked, passed }) {
  const z = 1.96, rate = passed / checked, center = rate + z * z / (2 * checked);
  return (center + z * Math.sqrt((rate * (1 - rate) + z * z / (4 * checked)) / checked)) / (1 + z * z / checked) < 0.9;
}
const rules = {
  now: change => change.status === 'Worse' || change.sensitive === true,
  fell: change => change.status === 'Worse',
  either: change => change.status === 'Worse' || clearlyUnder(change.recent)
};

/** One look after each full day. `rate` gives the true pass rate of a day. */
function looks(rate, perDay, days, next) {
  const list = [], found = [];
  let checked = 0, passed = 0;
  for (let day = 0; day < days; day++) {
    let good = 0;
    for (let i = 0; i < perDay; i++) good += next() < rate(day);
    list.push({ date: date(day), checked: perDay, passed: good, critical: 0 });
    checked += perDay;
    passed += good;
    if (day < 2) { found.push({ enough: false }); continue; }
    const checkDays = list.slice(-Math.ceil(400 / perDay) - 1), change = detect(checkDays);
    const { reason } = decide({ checked, passed, critical: 0, cost: 1e6, candidateCost: 1e5, checkDays });
    found.push({ enough: sequence(passed, checked).low >= 0.9, held: ['recent', 'drop'].includes(reason), change });
  }
  return found;
}

/** A model that stays the same: share of looks on hold and length of a hold, once the total is good enough. */
function steady(rate, perDay, { runs = 1200, seed = 31122026, checks = 1000 } = {}) {
  const next = random(seed), lengths = [];
  let enough = 0, held = 0;
  for (let run = 0; run < runs; run++) {
    let length = 0;
    for (const look of looks(() => rate, perDay, checks / perDay, next)) {
      if (look.enough) { enough++; held += look.held; }
      if (look.enough && look.held) length++; else if (length) { lengths.push(length * perDay); length = 0; }
    }
  }
  lengths.sort((a, b) => a - b);
  return { held: held / enough, median: lengths[lengths.length >> 1] ?? 0, long: lengths[Math.floor(lengths.length * 0.9)] ?? 0 };
}

/** Runs with a hold within 200 checks after 600 checks. With `to` equal to `from`, this is a false alarm. */
function noticed(from, to, perDay, { runs = 1200, seed = 7 } = {}) {
  const next = random(seed), start = 600 / perDay, hits = { now: 0, fell: 0, either: 0 };
  let used = 0;
  for (let run = 0; run < runs; run++) {
    const all = looks(day => day < start ? from : to, perDay, 800 / perDay, next);
    if (!all[start - 1].enough) continue;
    used++;
    for (const name in rules) hits[name] += all.slice(start).some(look => !look.enough || rules[name](look.change));
  }
  return Object.fromEntries(Object.entries(hits).map(([name, count]) => [name, count / used]));
}

if (require.main === module) {
  const pct = value => (value * 100).toFixed(1).padStart(6) + '%', rates = [0.93, 0.95, 0.97, 0.99];
  console.log('A model that stays the same: share of looks on hold, once all checks together are good enough');
  console.log('True rate  Checks a day  On hold  Median length  90% end within');
  for (const rate of rates) for (const perDay of [10, 20, 100]) {
    const { held, median, long } = steady(rate, perDay);
    console.log(String(rate * 100).padStart(8) + '%', String(perDay).padStart(13), pct(held).padStart(8), (median + ' checks').padStart(14), (long + ' checks').padStart(15));
  }
  console.log('\nRuns with a hold within the next 200 checks, after 600 good checks');
  console.log('Checks a day  Before  After  Rule in use  Only a real fall  Fall, or newest clearly under 90%');
  for (const perDay of [20, 100]) for (const [from, to] of [[0.95, 0.95], [0.97, 0.97], [0.95, 0.9], [0.97, 0.9], [0.97, 0.85], [0.97, 0.7]]) {
    const { now, fell, either } = noticed(from, to, perDay);
    console.log(String(perDay).padStart(12), (from * 100 + '%').padStart(7), (to * 100 + '%').padStart(6), pct(now).padStart(12), pct(fell).padStart(17), pct(either).padStart(34));
  }
}

module.exports = { steady, noticed };
