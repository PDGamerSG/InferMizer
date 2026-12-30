'use strict';

const { policy, lowerBound } = require('../src/engine');
const { interval } = require('../src/drift');
const { delta, logEvidence, threshold } = require('../src/parity');

const seed = 20261231, limit = 500;
const { minimum, threshold:target } = policy;

function random(initial = seed) {
  let state = initial;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2**32;
}

// One-sided binomial tail at the target. Start with all passes and add failures.
function fixedCut(n) {
  let mass = target ** n, tail = mass, k = n;
  while (tail <= 0.05) {
    mass *= k / (n - k + 1) * (1 - target) / target;
    tail += mass;
    k--;
  }
  return k + 1;
}

// All six rules are monotone in passes (or gains for a fixed loss count).
// Cache the cutoffs so exact counts, simulation and replay use the same test.
function firstPassing(n, passes) {
  let low = 0, high = n + 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (passes(mid)) high = mid; else low = mid + 1;
  }
  return low;
}

const cuts = { Raw40:[], Raw:[], Wilson:[], InferMizer:[], Exact200:[] };
for (let n = minimum; n <= limit; n++) {
  cuts.Raw[n] = Math.ceil(n * target);
  cuts.Wilson[n] = firstPassing(n, k => interval(k, n).low >= target);
  cuts.InferMizer[n] = firstPassing(n, k => lowerBound(k, n) >= target);
}
cuts.Raw40[minimum] = cuts.Raw[minimum];
cuts.Exact200[200] = fixedCut(200);

const parityCuts = [null];
function prepareParity(max) {
  for (let n = parityCuts.length; n <= max; n++) {
    const row = new Uint16Array(n + 1);
    for (let losses = 0; losses <= n; losses++) {
      row[losses] = firstPassing(n - losses, gains =>
        logEvidence(gains, losses, n - gains - losses, -delta) >= threshold);
    }
    parityCuts.push(row);
  }
}

// Unapproved paths use the full available budget, including for one-look rules.
function summary(hits, budget, runs = 1) {
  let approved = 0, median = budget, p90 = budget;
  for (let n = 1; n <= budget; n++) {
    approved += hits[n];
    if (approved >= 0.5 * runs && median === budget) median = n;
    if (approved >= 0.9 * runs && p90 === budget) p90 = n;
  }
  return { approval:Math.min(1, approved / runs), median, p90 };
}

function exactAbsolute(rate, rules = cuts) {
  const results = {};
  for (const [rule, cut] of Object.entries(rules)) {
    const budget = cut.length - 1;
    const live = new Float64Array(budget + 1), hits = new Float64Array(budget + 1);
    live[0] = 1;
    for (let n = 1; n <= budget; n++) {
      // Descend so both parent counts still describe the preceding check.
      for (let k = n; k >= 0; k--) {
        live[k] = live[k] * (1 - rate) + (k ? live[k - 1] * rate : 0);
        if (cut[n] !== undefined && k >= cut[n]) {
          hits[n] += live[k];
          live[k] = 0;
        }
      }
    }
    results[rule] = summary(hits, budget);
  }
  return results;
}

function exactParity(gain, loss, start = minimum) {
  prepareParity(limit);
  const live = Array.from({ length:limit + 1 }, () => new Float64Array(limit + 1));
  const hits = new Float64Array(limit + 1), tie = 1 - gain - loss;
  live[0][0] = 1;
  for (let n = 1; n <= limit; n++) {
    for (let r = n; r >= 0; r--) {
      const row = live[r], previous = live[r - 1];
      const cut = n < start ? n + 1 : parityCuts[n][r];
      for (let g = n - r; g >= 0; g--) {
        row[g] = row[g] * tie + (g ? row[g - 1] * gain : 0) + (r ? previous[g] * loss : 0);
        if (g >= cut) {
          hits[n] += row[g];
          row[g] = 0;
        }
      }
    }
  }
  return summary(hits, limit);
}

// Draw codes are current * 2 + candidate. Each rule sees the same prefix.
function trials(draw, runs, budget, start = minimum) {
  prepareParity(budget);
  const hits = {};
  for (const rule of [...Object.keys(cuts), 'Parity']) hits[rule] = new Uint32Array(budget + 1);
  for (let run = 0; run < runs; run++) {
    let passes = 0, gains = 0, losses = 0;
    let raw = 0, wilson = 0, engine = 0, parity = 0;
    for (let n = 1; n <= budget; n++) {
      const code = draw(n - 1);
      passes += code & 1;
      if (code === 1) gains++;
      if (code === 2) losses++;
      if (!parity && n >= start && gains >= parityCuts[n][losses]) parity = n;
      if (n < minimum) continue;
      if (n === minimum && passes >= cuts.Raw40[n]) hits.Raw40[n]++;
      if (n === 200 && passes >= cuts.Exact200[n]) hits.Exact200[n]++;
      if (!raw && passes >= cuts.Raw[n]) raw = n;
      if (!wilson && passes >= cuts.Wilson[n]) wilson = n;
      if (!engine && passes >= cuts.InferMizer[n]) engine = n;
    }
    hits.Raw[raw]++;
    hits.Wilson[wilson]++;
    hits.InferMizer[engine]++;
    hits.Parity[parity]++;
  }
  const results = {};
  for (const [rule, counts] of Object.entries(hits)) {
    const checks = rule === 'Parity' ? budget : Math.min(budget, cuts[rule].length - 1);
    results[rule] = summary(counts, checks, runs);
  }
  return results;
}

function simulate(gain, loss, both, runs, start = minimum, rand = random()) {
  return trials(() => {
    const u = rand();
    return u < gain ? 1 : u < gain + loss ? 2 : u < gain + loss + both ? 3 : 0;
  }, runs, limit, start);
}

function benchmark() {
  const rows = [], rand = random(), runs = 10000;
  const rates = [80,85,88,90,92,95,98];
  for (const score of rates) {
    for (const base of [85,95]) {
      const candidate = score / 100, current = base / 100;
      const gain = candidate * (1 - current), loss = current * (1 - candidate);
      const sample = simulate(gain, loss, candidate * current, runs, minimum, rand);
      function add(rule, result, good, baseline) {
        rows.push({ rule, candidate, current:baseline, truth:good ? 'good' : 'bad',
          badApproval:good ? null : result.approval, goodApproval:good ? result.approval : null,
          median:result.median, p90:result.p90, simulated:sample[rule].approval });
      }
      if (current === 0.85) {
        for (const [rule, result] of Object.entries(exactAbsolute(candidate))) {
          add(rule, result, candidate >= target, null);
        }
      }
      add('Parity', exactParity(gain, loss), score > base - 100 * delta, current);
    }
  }
  return { seed, runs, minimum, limit, delta, rows };
}

// Several equally bad candidates that fail independently. One wrong approval is enough to mislead a team.
function several() {
  const rows = [];
  for (const candidates of [1, 2, 3, 5, 8]) {
    const own = [];
    for (let n = minimum; n <= limit; n++) own[n] = firstPassing(n, k => lowerBound(k, n, candidates) >= target);
    const rules = { plain:cuts.InferMizer, split:own };
    const any = rate => Object.values(exactAbsolute(rate, rules)).map(result => 1 - (1 - result.approval) ** candidates);
    const [plain, split] = any(0.88), [edgePlain, edgeSplit] = any(0.8999), good = exactAbsolute(0.95, rules);
    rows.push({ candidates, plain, split, edgePlain, edgeSplit, checksPlain:good.plain.median, checksSplit:good.split.median });
  }
  return rows;
}

function severalTable(rows) {
  const pct = x => (x * 100).toFixed(2) + '%';
  return ['            Each 88% right    Each 89.99% right  Median checks at 95%', 'Candidates  Same 5%  Split    Same 5%  Split      Same 5%  Split',
    ...rows.map(r => [String(r.candidates).padEnd(10), pct(r.plain).padStart(8), pct(r.split).padStart(6), pct(r.edgePlain).padStart(10), pct(r.edgeSplit).padStart(6),
      String(r.checksPlain).padStart(10), String(r.checksSplit).padStart(6)].join(' '))].join('\n') + '\n';
}

function table({ seed, runs, rows }) {
  const pct = x => x === null ? '-' : (x * 100).toFixed(2) + '%';
  const lines = ['Seed ' + seed + '   ' + runs + ' simulated runs per pair',
    'Candidate Current Rule           Bad    Good  Median  P90     Sim'];
  for (const row of rows) {
    lines.push([pct(row.candidate).padEnd(9), pct(row.current).padEnd(7), row.rule.padEnd(10),
      pct(row.badApproval).padStart(7), pct(row.goodApproval).padStart(7),
      String(row.median).padStart(6), String(row.p90).padStart(4), pct(row.simulated).padStart(7)].join(' '));
  }
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  const data = { ...benchmark(), several:several() };
  process.stdout.write(process.argv.includes('--json') ? JSON.stringify(data, null, 2) + '\n' : table(data) + '\nSeveral candidates for one task\n' + severalTable(data.several));
}
module.exports = { several, exactAbsolute, exactParity, simulate, trials, random, seed, limit, table };
