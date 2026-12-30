'use strict';

// Checks the rule for several candidates by simulation. It shares no code with the exact
// calculation in benchmark.js except the rule under test. Candidates can fail on the same
// questions, and somebody looks after every check. `--changes SEED` compares three later changes of the
// rule with what was there before.
const { sequence, standing } = require('../src/engine');

const seed = 31122026, minimum = 40, limit = 500, target = 0.9;

// Mulberry32. Another generator than in benchmark.js, so that a flaw of one does not hide in both.
function random(state) {
  return () => {
    state = state + 0x6D2B79F5 | 0;
    let t = Math.imul(state ^ state >>> 15, 1 | state);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 2 ** 32;
  };
}

// Inverse of the normal distribution by halving. Only a few values are needed.
function normalCut(share) {
  const below = x => { // Abramowitz and Stegun 26.2.17
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const tail = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x > 0 ? 1 - tail : tail;
  };
  let low = -8, high = 8;
  for (let i = 0; i < 60; i++) { const middle = (low + high) / 2; if (below(middle) < share) low = middle; else high = middle; }
  return low;
}

/** The fewest passes that approve at each number of checks. Fewer failures never hurt, so one count is enough. */
function needed(penalty, most = limit) {
  const need = [];
  let passed = 0;
  for (let n = minimum; n <= most; n++) {
    passed = Math.max(0, passed - 1);
    while (passed <= n && sequence(passed, n, 0.05 / penalty).low < target) passed++;
    need[n] = passed;
  }
  return need;
}

/**
 * `rates` are the true pass rates. `shared` is the correlation of a hidden difficulty of each
 * question (0 = independent, 1 = the same questions fail for all). Returns the share of runs with
 * any wrong approval, with a wrong final choice (the first in the list that was approved, because
 * the list goes from cheap to dear), and with a good candidate found.
 */
function simulate(rates, { compared = rates.length, shared = 0, runs = 4000, looks = 1, start = seed } = {}) {
  const need = needed(compared), rand = random(start), cuts = rates.map(normalCut);
  const own = Math.sqrt(1 - shared), common = Math.sqrt(shared);
  let spare = null;
  const normal = () => { // Box and Muller
    if (spare !== null) { const value = spare; spare = null; return value; }
    const r = Math.sqrt(-2 * Math.log(1 - rand())), angle = 2 * Math.PI * rand();
    spare = r * Math.sin(angle);
    return r * Math.cos(angle);
  };
  let any = 0, final = 0, found = 0;
  for (let run = 0; run < runs; run++) {
    const passed = new Uint16Array(rates.length), approved = new Uint8Array(rates.length);
    for (let n = 1; n <= limit; n++) {
      const hard = shared ? normal() * common : 0;
      for (let c = 0; c < rates.length; c++) {
        if (hard + own * (shared === 1 ? 0 : normal()) < cuts[c]) passed[c]++;
        if (n >= minimum && (n - minimum) % looks === 0 && passed[c] >= need[n]) approved[c] = 1;
      }
    }
    const wrong = c => approved[c] && rates[c] < target;
    if (rates.some((_, c) => wrong(c))) any++;
    if (wrong(approved.indexOf(1))) final++;
    if (rates.some((rate, c) => approved[c] && rate >= target)) found++;
  }
  return { any: any / runs, final: final / runs, found: found / runs };
}

const pct = value => (value * 100).toFixed(1) + '%';

/**
 * Candidates that a team adds one after another, each tested for 500 checks. `before` judges each
 * with the number of candidates known at that time, as the tools once did. The rule now takes the
 * later ones from a part of the 5% that the first comparison does not use.
 */
function later(count, { before = false, good = 0, runs = 4000, start = seed } = {}) {
  const day = i => '2026-01-' + String(i + 1).padStart(2, '0'), rand = random(start);
  const needs = Array.from({ length: count }, (_, i) => {
    const known = Array.from({ length: i + 1 }, (_, j) => ({ candidate: 'm' + j, since: day(j) }));
    return needed(before ? i + 1 : standing(known, 'm' + i).penalty);
  });
  let wrong = 0, found = 0;
  for (let run = 0; run < runs; run++) {
    let any = false;
    for (let c = 0; c < count; c++) {
      const rate = c + 1 === good ? 0.95 : 0.8999;
      let hit = false;
      for (let n = 1, passed = 0; n <= limit && !hit; n++) { if (rand() < rate) passed++; hit = n >= minimum && passed >= needs[c][n]; }
      if (hit && c + 1 === good) found++; else if (hit) any = true;
    }
    if (any) wrong++;
  }
  return { wrong: wrong / runs, found: found / runs };
}

/**
 * Every question comes `size` times. `link` is the chance that a copy ends like the first one, and
 * otherwise it passes or fails on its own. `before` counts every copy, and the rule now counts one.
 */
function copies(size, { before = false, rate = 0.8999, link = 1, runs = 4000, start = seed } = {}) {
  const need = needed(1), rand = random(start);
  let approved = 0;
  for (let run = 0; run < runs; run++) {
    let passed = 0, checked = 0, first = false, hit = false;
    for (let n = 0; n < limit && !hit; n++) {
      const own = rand() < rate, copy = n % size !== 0;
      if (!copy) first = own;
      const pass = copy && rand() < link ? first : own;
      if (copy && !before) continue;
      checked++;
      if (pass) passed++;
      hit = checked >= minimum && passed >= need[checked];
    }
    if (hit) approved++;
  }
  return approved / runs;
}

/**
 * Eight candidates, one of them good, and 4,000 calls to spend. `drop` stops a candidate when its
 * checks already prove that it misses the target, and the calls go to the others.
 */
function budget(others, { drop, shared = 0.5, runs = 1500, start = seed } = {}) {
  const rates = [...Array(7).fill(others), 0.95], most = drop ? 2000 : limit, need = needed(8, most), cuts = rates.map(normalCut), rand = random(start);
  const hopeless = [];
  for (let n = minimum, k = 0; n <= most; n++) { while (sequence(k + 1, n, 0.05 / 8).high < target) k++; hopeless[n] = sequence(k, n, 0.05 / 8).high < target ? k : -1; }
  const own = Math.sqrt(1 - shared), common = Math.sqrt(shared), normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  let wrong = 0, found = 0;
  for (let run = 0; run < runs; run++) {
    const passed = new Uint16Array(8);
    let live = rates.map((_, c) => c), calls = 0, any = false;
    for (let n = 1; n <= most && live.length && calls + live.length <= 4000; n++) {
      const hard = common * normal();
      calls += live.length;
      for (const c of live) if (hard + own * normal() < cuts[c]) passed[c]++;
      if (n < minimum) continue;
      live = live.filter(c => {
        if (passed[c] >= need[n]) { if (rates[c] < target) any = true; else found++; return false; }
        return !drop || passed[c] > hopeless[n];
      });
    }
    if (any) wrong++;
  }
  return { wrong: wrong / runs, found: found / runs };
}

/** The three changes, before and after, with one seed. */
function changes(start) {
  const lines = ['Seed ' + start, 'Candidates added one after another, all just below 90%: any wrong approval'];
  const show = (name, list) => lines.push('  ' + name.padEnd(38) + list.map(([label, value]) => label + ' ' + pct(value).padStart(6)).join('   '));
  for (const [name, before] of [['before', true], ['now', false]]) show(name, [1, 2, 3, 8].map(n => [n + ' models', later(n, { before, start }).wrong]));
  lines.push('A good model (95%) that comes first, second or third: found within 500 checks');
  for (const [name, before] of [['before', true], ['now', false]]) show(name, [1, 2, 3].map(n => ['no. ' + n, later(n, { before, good: n, start }).found]));
  lines.push('Copies of each question that pass or fail together, model just below 90%: wrong approval');
  for (const [name, before] of [['before', true], ['now', false]]) show(name, [1, 2, 5, 10].map(n => [n + ' times', copies(n, { before, start })]));
  lines.push('The same copies, good model (95%): found within 500 requests');
  for (const [name, before] of [['before', true], ['now', false]]) show(name, [1, 2, 5, 10].map(n => [n + ' times', copies(n, { before, rate: 0.95, start })]));
  lines.push('Copies that are only partly alike (half end like the first), model just below 90%: wrong approval');
  for (const [name, before] of [['before', true], ['now', false]]) show(name, [2, 5, 10].map(n => [n + ' times', copies(n, { before, link: 0.5, start })]));
  lines.push('One good model (95%) among eight, 4,000 calls: found, and any wrong approval');
  for (const [name, drop] of [['all eight to the end', false], ['hopeless ones dropped', true]]) show(name, [0.8999, 0.85, 0.75].map(rate => { const r = budget(rate, { drop, start }); return ['others ' + pct(rate), r.found, r.wrong]; }).flatMap(([label, found, wrong]) => [[label, found], ['wrong', wrong]]));
  return lines.join('\n') + '\n';
}

const list = (n, rate) => Array(n).fill(rate);
const cases = [
  { name: 'All just below 90%', rates: n => list(n, 0.8999) },
  { name: 'All at 88%', rates: n => list(n, 0.88) },
  { name: 'All at 85%', rates: n => list(n, 0.85) },
  { name: 'One at 95%, others just below 90%', rates: n => [...list(n - 1, 0.8999), 0.95] },
  { name: 'All at 95%', rates: n => list(n, 0.95) }
];

function study(runs) {
  const rows = [];
  for (const { name, rates } of cases) for (const count of [1, 3, 8]) for (const shared of count === 1 ? [0] : [0, 0.5, 0.9]) {
    rows.push({ name, count, shared, split: simulate(rates(count), { shared, runs }), plain: simulate(rates(count), { shared, runs, compared: 1 }) });
  }
  return rows;
}

function table(rows) {
  const lines = ['                                    Models  Shared  Any wrong approval  Wrong final choice  Good model found', '                                            errors    Full 5%  Split 5%    Full 5%  Split 5%   Full 5%  Split 5%'];
  for (const { name, count, shared, split, plain } of rows) lines.push([name.padEnd(35), String(count).padStart(6), String(shared).padStart(7),
    pct(plain.any).padStart(10), pct(split.any).padStart(9), pct(plain.final).padStart(10), pct(split.final).padStart(9), pct(plain.found).padStart(9), pct(split.found).padStart(9)].join(' '));
  return lines.join('\n') + '\n';
}

if (require.main === module && process.argv[2] === '--changes') process.stdout.write(changes(Number(process.argv[3] ?? seed)));
else if (require.main === module) process.stdout.write('Seed ' + seed + ', 4000 runs, a look after every check from ' + minimum + ' to ' + limit + '\n' + table(study(4000)));
module.exports = { later, copies, budget, changes, simulate, needed, normalCut, study, table, seed };
