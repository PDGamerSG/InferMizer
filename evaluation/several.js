'use strict';

// Checks the rule for several candidates by simulation. It shares no code with the exact
// calculation in benchmark.js except the rule under test. Candidates can fail on the same
// questions, and somebody looks after every check.
const { sequence } = require('../src/engine');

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
function needed(compared) {
  const need = [];
  let passed = 0;
  for (let n = minimum; n <= limit; n++) {
    passed = Math.max(0, passed - 1);
    while (passed <= n && sequence(passed, n, 0.05 / compared).low < target) passed++;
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

/**
 * Two ways to break the guarantee, with candidates just below the target.
 * `oneByOne`: a team tests one candidate to the end and then thinks of the next one. Each is judged
 * with the number of candidates known at that time, as the tools count them.
 * `repeats`: every question comes with near copies that pass or fail together.
 */
function oneByOne(count, { runs = 4000, rate = 0.8999, start = seed } = {}) {
  const rand = random(start), needs = Array.from({ length: count }, (_, i) => needed(i + 1));
  let wrong = 0;
  for (let run = 0; run < runs; run++) {
    if (needs.some(need => {
      let hit = false;
      for (let n = 1, passed = 0; n <= limit; n++) { if (rand() < rate) passed++; if (n >= minimum && passed >= need[n]) hit = true; }
      return hit;
    })) wrong++;
  }
  return wrong / runs;
}
function repeats(size, { runs = 4000, rate = 0.8999, start = seed } = {}) {
  const need = needed(1), rand = random(start);
  let wrong = 0;
  for (let run = 0; run < runs; run++) {
    let passed = 0, pass = false, hit = false;
    for (let n = 1; n <= limit && !hit; n++) {
      if ((n - 1) % size === 0) pass = rand() < rate;
      if (pass) passed++;
      hit = n >= minimum && passed >= need[n];
    }
    if (hit) wrong++;
  }
  return wrong / runs;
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

const pct = value => (value * 100).toFixed(1) + '%';
function breaks(runs) {
  return ['Candidates added one after another: ' + [1, 2, 3, 5, 8].map(n => n + ' gives ' + pct(oneByOne(n, { runs }))).join(', '),
    'Near copies of each question: ' + [1, 2, 5, 10].map(n => n + ' gives ' + pct(repeats(n, { runs }))).join(', ')].join('\n') + '\n';
}

function table(rows) {
  const lines = ['                                    Models  Shared  Any wrong approval  Wrong final choice  Good model found', '                                            errors    Full 5%  Split 5%    Full 5%  Split 5%   Full 5%  Split 5%'];
  for (const { name, count, shared, split, plain } of rows) lines.push([name.padEnd(35), String(count).padStart(6), String(shared).padStart(7),
    pct(plain.any).padStart(10), pct(split.any).padStart(9), pct(plain.final).padStart(10), pct(split.final).padStart(9), pct(plain.found).padStart(9), pct(split.found).padStart(9)].join(' '));
  return lines.join('\n') + '\n';
}

if (require.main === module) process.stdout.write('Seed ' + seed + ', 4000 runs, a look after every check from ' + minimum + ' to ' + limit + '\n' + table(study(4000)) + '\nWhat breaks the guarantee (wrong approvals just below 90%)\n' + breaks(4000));
module.exports = { oneByOne, repeats, breaks, simulate, needed, normalCut, study, table, seed };
