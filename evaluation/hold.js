'use strict';

// Compares rules that put an approved model on hold because of its newest checks. All results are
// simulated, and every rule sees the same checks. Nothing here changes a decision of the product.
const { sequence } = require('../src/engine');
const { detect, difference } = require('../src/drift');

const goal = 0.9, day0 = Date.UTC(2026, 0, 1);
const date = day => new Date(day0 + day * 86400000).toISOString().slice(0, 10);

function random(seed) {
  let state = seed;
  return () => { state = state + 0x6d2b79f5 | 0; let t = Math.imul(state ^ state >>> 15, 1 | state); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 2 ** 32; };
}

/** The newest whole days that hold at least `size` checks. */
function newest(days, size) {
  let checked = 0, passed = 0;
  for (let i = days.length - 1; i >= 0 && checked < size; i--) { checked += days[i].checked; passed += days[i].passed; }
  return { checked, passed };
}

function wilsonUnder({ checked, passed }) {
  const z = 1.96, rate = passed / checked, center = rate + z * z / (2 * checked);
  return (center + z * Math.sqrt((rate * (1 - rate) + z * z / (4 * checked)) / checked)) / (1 + z * z / checked) < goal;
}
const over = ({ checked, passed }) => checked >= 20 && passed < goal * checked - 1e-9;
function anyOver(days, size) {
  let checked = 0, passed = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    checked += days[i].checked;
    passed += days[i].passed;
    if (checked >= size && over({ checked, passed })) return true;
  }
  return false;
}
function provenSmall(days) {
  let checked = 0, passed = 0;
  for (let i = days.length - 1; i >= 0 && checked < 100; i--) {
    checked += days[i].checked;
    passed += days[i].passed;
    if (checked < 100 && passed < goal * checked && sequence(passed, checked).high < goal) return true;
  }
  return false;
}
const under = ({ checked, passed }) => checked >= 20 && sequence(passed, checked).high < goal;

/**
 * Evidence that the pass rate has been under the goal since some day, for every possible first day.
 * For a rate q under the goal, a pass multiplies the evidence by q / goal and a failure by
 * (1 - q) / (1 - goal). While the true rate is at the goal or above, this product does not grow on
 * average, for any q. So neither does a mean over several q and over all first days, whose weights
 * 1/2, 1/6, 1/12 and so on add up to one. By Ville's inequality it reaches 20 in at most 5% of
 * cases, over all looks together. The weight of a first day depends on the calendar, not on results.
 */
const gaps = [0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64];
function sinceAnyDay(days) {
  const first = days.length ? Date.parse(days[0].date) : 0, sums = gaps.map(() => 0);
  for (const { date: when, checked, passed } of days) {
    const n = Math.round((Date.parse(when) - first) / 86400000) + 1, weight = 1 / (n * (n + 1));
    gaps.forEach((gap, i) => {
      const q = goal - gap, log = passed * Math.log(q / goal) + (checked - passed) * Math.log((1 - q) / (1 - goal));
      sums[i] = Math.min(1e300, (sums[i] + weight) * Math.exp(Math.min(600, log)));
    });
  }
  return sums.reduce((sum, value) => sum + value, 0) / gaps.length;
}

// Each rule gets all days, oldest first, and says whether the switch must wait.
const rules = {
  'A  old: against a perfect start': days => {
    const { status, recent, before } = detect(days.slice(-80));
    return status !== 'Too few checks' && (status === 'Worse' || difference(recent, { ...before, passed: before.checked }).high < 0);
  },
  'B  fall, or newest 50 under goal': days => { const change = detect(days.slice(-80)); return change.status === 'Worse' || (change.recent.checked >= 20 && wilsonUnder(change.recent)); },
  'C1 newest 50 under goal': days => under(newest(days, 50)),
  'C2 newest 200 under goal': days => under(newest(days, 200)),
  'C3 under goal since any day': days => sinceAnyDay(days) >= 20,
  // Waiting is the safe side, so it needs no proof: more bad answers than the goal allows are enough.
  'D1 newest 100 over the limit': days => over(newest(days, 100)),
  'D2 newest 200 over the limit': days => over(newest(days, 200)),
  // One more failure can complete the newest 100 and push an older bad day out. Looking at every newest
  // group of at least 100 avoids that: a failure can only add to each group.
  'D3 any newest 100 or more over': days => anyOver(days, 100),
  // A small newest group counts as well if it already proves a rate under the goal, such as 30 failures in a row.
  'D4 D3, or a small group proves it': days => anyOver(days, 100) || provenSmall(days),
  'none: only all checks together': () => false
};
const names = Object.keys(rules);
/** The same rule by the first letters of its name. */
const rule = start => rules[names.find(name => name.startsWith(start))];
const enough = days => { const all = newest(days, Infinity); return all.checked >= 40 && sequence(all.passed, all.checked).low >= goal; };

/** Checks of one model. `rate` gives the true pass rate of a check by its number. */
function days(next, rate, perDay, checks) {
  const list = [];
  for (let n = 0; n < checks; n += perDay) {
    let passed = 0;
    for (let i = 0; i < perDay; i++) passed += next() < rate(n + i);
    list.push({ date: date(n / perDay), checked: perDay, passed, critical: 0 });
  }
  return list;
}

/** A model that stays the same: share of looks on hold once all checks are good enough, and runs with any hold. */
function steady(rate, perDay, { runs = 600, seed = 31122026, checks = 1000 } = {}) {
  const next = random(seed), result = Object.fromEntries(names.map(name => [name, { held: 0, runs: 0 }]));
  let looks = 0;
  for (let run = 0; run < runs; run++) {
    const all = days(next, () => rate, perDay, checks), hit = new Set();
    for (let n = 1; n <= all.length; n++) {
      const seen = all.slice(0, n);
      if (!enough(seen)) continue;
      looks++;
      for (const name of names) if (rules[name](seen)) { result[name].held++; hit.add(name); }
    }
    for (const name of hit) result[name].runs++;
  }
  return Object.fromEntries(names.map(name => [name, { looks: result[name].held / looks, runs: result[name].runs / runs }]));
}

/**
 * A model that falls after 600 good checks: how many checks pass until the switch must wait, for this
 * rule or because all checks together are no longer enough. `block` is how finely the days show the order.
 */
function falls(from, to, perDay, { runs = 600, seed = 7, at = 600, more = 600 } = {}) {
  const next = random(seed), waits = Object.fromEntries(names.map(name => [name, []]));
  for (let run = 0; run < runs; run++) {
    const all = days(next, n => n < at ? from : to, perDay, at + more), start = Math.floor(at / perDay);
    if (!enough(all.slice(0, start)) ) continue;
    for (const name of names) {
      let found = Infinity;
      for (let n = start + 1; n <= all.length && found === Infinity; n++) {
        const seen = all.slice(0, n);
        if (!enough(seen) || rules[name](seen)) found = n * perDay - at;
      }
      waits[name].push(found);
    }
  }
  return Object.fromEntries(names.map(name => {
    const list = waits[name].sort((a, b) => a - b);
    return [name, { median: list[list.length >> 1], within: list.filter(n => n <= 200).length / list.length }];
  }));
}

/** A model exactly at the goal must not be held. Share of runs with a hold at any look, whatever all checks say. */
function edge(rate, checks, { runs = 400, seed = 3, perDay = 20 } = {}) {
  const next = random(seed), hits = Object.fromEntries(names.map(name => [name, 0]));
  for (let run = 0; run < runs; run++) {
    const all = days(next, () => rate, perDay, checks);
    for (const name of names) for (let n = 3; n <= all.length; n++) if (rules[name](all.slice(0, n))) { hits[name]++; break; }
  }
  return Object.fromEntries(names.map(name => [name, hits[name] / runs]));
}

/**
 * Random histories in which a rule holds a model that is good enough in total. Then the evidence gets
 * worse in one of three ways. Counts how often that lifts the hold.
 */
function breaks({ cases = 20000, seed = 99 } = {}) {
  const next = random(seed), below = n => Math.floor(next() * n);
  const ways = {
    'a pass becomes a failure': list => { const day = list.filter(item => item.passed)[below(list.filter(item => item.passed).length)]; if (day) day.passed--; },
    'one more failure on a known day': list => { list[below(list.length)].checked++; },
    'one more day with a failure': list => { const free = Array.from({ length: 30 }, (_, i) => date(i)).filter(when => !list.some(item => item.date === when)); list.push({ date: free[below(free.length)], checked: 1, passed: 0, critical: 0 }); list.sort((a, b) => a.date.localeCompare(b.date)); }
  };
  const found = Object.fromEntries(names.map(name => [name, { holds: 0, ...Object.fromEntries(Object.keys(ways).map(way => [way, 0])) }]));
  for (let i = 0; i < cases; i++) {
    const volume = [8, 20, 60, 200][below(4)], good = 0.93 + next() * 0.07, last = 0.6 + next() * 0.4, count = 3 + below(12), turn = 1 + below(count);
    const list = Array.from({ length: count }, (_, n) => { const checked = 1 + below(volume * 2); let passed = 0; for (let k = 0; k < checked; k++) passed += next() < (n < turn ? good : last); return { date: date(n * 2 + 2), checked, passed, critical: 0 }; });
    if (!enough(list)) continue;
    const worse = Object.entries(ways).map(([way, change]) => { const copy = list.map(item => ({ ...item })); change(copy); return [way, copy, enough(copy)]; });
    for (const name of names) if (rules[name](list)) {
      found[name].holds++;
      for (const [way, copy, still] of worse) if (still && !rules[name](copy)) found[name][way]++;
    }
  }
  return found;
}

/** The same fall in the middle of a day, with the order inside the day known in blocks of 10 or hidden in one total. */
function hidden(from, to, perDay, { runs = 600, seed = 5 } = {}) {
  const next = random(seed), at = perDay * Math.ceil(600 / perDay) + perDay / 2, waits = Object.fromEntries(names.map(name => [name, { known: [], hidden: [] }]));
  for (let run = 0; run < runs; run++) {
    const fine = days(next, n => n < at ? from : to, 10, at + perDay / 2 + perDay * Math.ceil(600 / perDay)), step = perDay / 10;
    const whole = []; for (let i = 0; i + step <= fine.length; i += step) whole.push({ ...fine[i], date: date(whole.length), checked: perDay, passed: fine.slice(i, i + step).reduce((sum, item) => sum + item.passed, 0) });
    for (const name of names) for (const [kind, list, size] of [['known', fine, 10], ['hidden', whole, perDay]]) {
      let found = Infinity;
      for (let n = Math.ceil((at + 1) / size); n <= list.length && found === Infinity; n++) { const seen = list.slice(0, n); if (!enough(seen) || rules[name](seen)) found = n * size - at; }
      waits[name][kind].push(found);
    }
  }
  const middle = list => list.sort((a, b) => a - b)[list.length >> 1];
  return Object.fromEntries(names.map(name => [name, { known: middle(waits[name].known), hidden: middle(waits[name].hidden) }]));
}

// Repeat D4, the rule in use, at 20 checks a day. Split the questions into two files and
// repeat one of them each day. Copies have a later ID and the same label.
function records(rate, to) {
  const checks = require('../src/checks'), next = random(to ? 7 : 31122026);
  let looks = 0, held = 0, runs = 0;
  const waits = [];
  for (let run = 0; run < 600; run++) {
    const list = days(next, n => to && n >= 600 ? to : rate, 20, to ? 1200 : 1000);
    const files = [[], []];
    for (const [d, day] of list.entries()) for (let i = 0; i <= 20; i++) {
      const hex = n => n.toString(16).padStart(16, '0');
      files[i % 2].push(JSON.stringify({ type: 'check', v: 1, date: day.date, id: hex(d * 21 + i), family: hex(d * 20 + i % 20),
        employee: 'P', team: 'T', task: 'T', current: 'L', candidate: 'S', costMicros: 100, candidateCostMicros: 1,
        outcome: i % 20 < day.passed ? 'pass' : 'fail', sure: true, basis: 'rule', critical: false }));
    }
    const data = files.flatMap(file => checks.parse([...file, JSON.stringify({ type: 'end', v: 1, checks: file.length, candidates: 0 })].join('\n')));
    let hit = false, wait = Infinity;
    for (let n = to ? 30 : 1; n <= list.length; n++) {
      const [item] = checks.decide(data.filter(r => r.date <= list[n - 1].date));
      if (item.checked !== n * 20) throw Error('Unexpected independent count');
      if (to) {
        if (n === 30 && !item.supported) { wait = null; break; }
        if (n > 30 && item.status !== 'Recommend') { wait = n * 20 - 600; break; }
      } else if (item.supported) {
        looks++;
        if (item.reason === 'recent') { held++; hit = true; }
      }
    }
    if (hit) runs++;
    if (wait !== null) waits.push(wait);
  }
  waits.sort((a, b) => a - b);
  return to ? { median: waits[waits.length >> 1], within: waits.filter(n => n <= 200).length / waits.length }
    : { looks: held / looks, runs: runs / 600 };
}

if (require.main === module && process.argv.includes('--records')) {
  const used = names.find(name => name.startsWith('D4'));
  for (const rate of [0.92, 0.95, 0.98]) console.log(rate, steady(rate, 20)[used], records(rate));
  for (const to of [0.88, 0.85, 0.70]) console.log('0.95 to', to, falls(0.95, to, 20)[used], records(0.95, to));
} else if (require.main === module) {
  const pct = value => (value * 100).toFixed(1) + '%', cell = value => String(value).padStart(13), show = n => n === Infinity ? 'over 600' : String(n);
  const table = (title, heads, rows) => { console.log('\n' + title + '\n' + ''.padEnd(34) + heads.map(cell).join('')); for (const name of names) console.log(name.padEnd(34) + rows.map(row => cell(row(name))).join('')); };
  for (const perDay of [10, 20, 100]) {
    const rates = [0.92, 0.95, 0.98], found = rates.map(rate => steady(rate, perDay));
    table('Steady model, ' + perDay + ' checks a day, 1,000 checks. Looks on hold, and runs with any hold', rates.flatMap(rate => [rate * 100 + '% looks', 'runs']),
      found.flatMap(item => [name => pct(item[name].looks), name => pct(item[name].runs)]));
  }
  for (const perDay of [20, 100]) for (const from of [0.95, 0.98]) {
    const to = [0.88, 0.85, 0.7], found = to.map(rate => falls(from, rate, perDay));
    table('Falls from ' + from * 100 + '%, ' + perDay + ' checks a day. Median checks until the switch waits, and share within 200', to.flatMap(rate => ['to ' + rate * 100 + '%', 'in 200']),
      found.flatMap(item => [name => show(item[name].median), name => pct(item[name].within)]));
  }
  const small = falls(0.95, 0.9, 20);
  table('Falls from 95% to 90%, which still meets the goal, 20 checks a day', ['median', 'in 200'], [name => show(small[name].median), name => pct(small[name].within)]);
  const long = [0.88, 0.85, 0.7].map(rate => falls(0.95, rate, 20, { at: 3000, more: 1200, runs: 200 }));
  table('The same after 3,000 checks at 95%, 20 checks a day, 1,200 checks watched', ['to 88%', 'in 200', 'to 85%', 'in 200', 'to 70%', 'in 200'],
    long.flatMap(item => [name => item[name].median === Infinity ? 'over 1200' : show(item[name].median), name => pct(item[name].within)]));
  const limit = [edge(0.9, 1000), edge(0.9, 5000, { runs: 200 })];
  table('A model at exactly 90%. Runs with a hold at any of all looks, 20 checks a day', ['1,000 checks', '5,000 checks'], limit.map(item => name => pct(item[name])));
  const order = [100, 300].map(perDay => hidden(0.97, 0.7, perDay));
  table('Falls from 97% to 70% in the middle of a day. Median checks until the switch waits, order known or hidden in one total', ['100 known', '100 hidden', '300 known', '300 hidden'],
    order.flatMap(item => [name => show(item[name].known), name => show(item[name].hidden)]));
  const found = breaks(), ways = Object.keys(found[names[0]]);
  table('20,000 random histories. Holds of a model that is good enough in total, and how often worse evidence lifts one', ['holds', 'pass to fail', 'more on a day', 'one more day'], ways.map(way => name => found[name][way]));
}

module.exports = { rule, steady, falls, edge, breaks, hidden, sinceAnyDay, names, goal, date };
