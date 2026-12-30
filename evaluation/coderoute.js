'use strict';

// Runs the approval rule on CodeRouteBench, a public set of coding requests with a judgment for
// every model. docs/coderoute-plan.md fixes the method. It was written before anybody opened the data.
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { policy, verdict } = require('../src/engine');
const { random, seed } = require('./benchmark');

const splits = 200, share = 0.7, targets = [0.9, 0.85, 0.8, 0.7];

/** Read the folder of a local copy. Only judgments, costs and the category are kept, never a text. */
async function read(folder) {
  const data = path.join(folder, 'data');
  const files = fs.readdirSync(data).filter(name => /^benchmark-\d+\.jsonl$/.test(name)).sort();
  if (!files.length) throw new Error('No data/benchmark-*.jsonl in the folder');
  const rows = [];
  let models;
  for (const file of files) {
    let n = 0;
    for await (const line of createInterface({ input: fs.createReadStream(path.join(data, file)), crlfDelay: Infinity })) {
      n++;
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { throw new Error(file + ', line ' + n + ' is not valid JSON'); }
      const { category, acceptability, generation_cost: cost } = row;
      models ??= Object.keys(acceptability ?? {}).sort();
      const complete = typeof category === 'string' && category && models.length > 1 && models.every(name =>
        [0, 1].includes(Number(acceptability?.[name])) && Number.isFinite(cost?.[name]) && cost[name] >= 0);
      if (!complete) throw new Error(file + ', line ' + n + ' has an unknown form');
      rows.push({ category, pass: models.map(name => Number(acceptability[name])), cost: models.map(name => cost[name]) });
    }
  }
  // The reference is acceptable by construction, so exactly one model must pass everywhere.
  const always = models.flatMap((_, i) => rows.every(row => row.pass[i] === 1) ? [i] : []);
  if (always.length !== 1) throw new Error('The reference model is not clear');
  return { rows, models, reference: always[0] };
}

const sum = (list, value) => list.reduce((total, item) => total + value(item), 0);
const group = rows => rows.reduce((map, row) => map.set(row.category, [...(map.get(row.category) ?? []), row]), new Map());

/** One choice of model for each category, made from the calibration rows only. */
function choose(calibration, categories, candidates, reference, target) {
  const meanCost = (rows, m) => sum(rows, row => row.cost[m]) / rows.length;
  const rate = (rows, m) => sum(rows, row => row.pass[m]) / rows.length;
  const cheapest = (rows, list) => list.reduce((best, m) => best === null || meanCost(rows, m) < meanCost(rows, best) ? m : best, null);
  const byCategory = group(calibration), everywhere = m => new Map(categories.map(name => [name, m]));
  const perTask = passes => new Map(categories.map(name => {
    const rows = byCategory.get(name) ?? [];
    return [name, rows.length ? cheapest(rows, candidates.filter(m => passes(rows, m))) ?? reference : reference];
  }));
  const micros = (rows, m) => Math.round(sum(rows, row => row.cost[m]) * 1e6);
  const single = cheapest(calibration, candidates.filter(m => rate(calibration, m) >= target));
  return {
    'Keep the reference': everywhere(reference),
    'Always cheapest': everywhere(cheapest(calibration, candidates)),
    'Best single model': everywhere(single ?? reference),
    'Raw rate per task': perTask((rows, m) => rows.length >= policy.minimum && meanCost(rows, m) < meanCost(rows, reference) && rate(rows, m) >= target),
    'InferMizer': perTask((rows, m) => verdict({ cost: micros(rows, reference), candidateCost: micros(rows, m), checked: rows.length,
      passed: sum(rows, row => row.pass[m]), critical: 0, compared: candidates.length }, { ...policy, threshold: target }) === 'Recommend')
  };
}

/** Results on held-out rows. A bad switch goes to a model whose rate over the whole category misses the target. */
function score(choice, test, truth, reference, target) {
  let cost = 0, redo = 0, full = 0, failed = 0, moved = 0;
  for (const row of test) {
    const m = choice.get(row.category), miss = row.pass[m] === 0;
    cost += row.cost[m];
    full += row.cost[reference];
    if (miss) { failed++; redo += row.cost[reference]; }
    if (m !== reference) moved++;
  }
  const switched = [...choice].filter(([, m]) => m !== reference);
  return { saving: 1 - cost / full, savingAfterRedo: 1 - (cost + redo) / full, failed: failed / test.length, moved: moved / test.length,
    switches: switched.length, bad: switched.filter(([name, m]) => truth.get(name)[m] < target).length };
}

function run({ rows, models, reference }, { runs = splits } = {}) {
  const candidates = models.map((_, i) => i).filter(i => i !== reference), all = group(rows), categories = [...all.keys()].sort();
  const truth = new Map([...all].map(([name, list]) => [name, models.map((_, m) => sum(list, row => row.pass[m]) / list.length)]));
  const results = [];
  for (const target of targets) {
    const rand = random(seed), found = new Map(); // The same splits for every target.
    for (let r = 0; r < runs; r++) {
      const order = [...rows];
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      const cut = Math.round(order.length * share), test = order.slice(cut);
      for (const [rule, choice] of Object.entries(choose(order.slice(0, cut), categories, candidates, reference, target))) {
        if (!found.has(rule)) found.set(rule, []);
        found.get(rule).push(score(choice, test, truth, reference, target));
      }
    }
    for (const [rule, list] of found) {
      const mean = field => sum(list, item => item[field]) / list.length;
      const range = field => { const sorted = list.map(item => item[field]).sort((a, b) => a - b); return [sorted[Math.floor(0.05 * (runs - 1))], sorted[Math.ceil(0.95 * (runs - 1))]]; };
      results.push({ target, rule, saving: mean('saving'), savingRange: range('saving'), savingAfterRedo: mean('savingAfterRedo'), failed: mean('failed'), moved: mean('moved'),
        switches: mean('switches'), bad: mean('bad'), anyBad: list.filter(item => item.bad).length / runs });
    }
  }
  return { requests: rows.length, categories: categories.length, candidates: candidates.length, runs, share, seed,
    sizes: Object.fromEntries([...all].map(([name, list]) => [name, list.length])), rates: Object.fromEntries([...truth].map(([name, list]) => [name, candidates.map(m => list[m])])), results };
}

function table({ results }) {
  const pct = value => (value * 100).toFixed(1) + '%';
  const lines = ['Target  Rule                  Saving   5% to 95%         After redo  Not accepted  Moved   Switches  Bad   Any bad'];
  for (const r of results) {
    lines.push([pct(r.target).padEnd(7), r.rule.padEnd(20), pct(r.saving).padStart(7), (pct(r.savingRange[0]) + ' to ' + pct(r.savingRange[1])).padStart(17),
      pct(r.savingAfterRedo).padStart(11), pct(r.failed).padStart(13), pct(r.moved).padStart(6), r.switches.toFixed(2).padStart(9), r.bad.toFixed(2).padStart(5), pct(r.anyBad).padStart(9)].join(' '));
  }
  return lines.join('\n') + '\n';
}

if (require.main === module) {
  const [folder, flag] = process.argv.slice(2);
  (async () => {
    if (!folder) throw new Error('Usage: node evaluation/coderoute.js FOLDER [--json]');
    const result = run(await read(folder));
    process.stdout.write(flag === '--json' ? JSON.stringify(result, null, 2) + '\n' : table(result));
  })().catch(error => { console.error(error.code ? 'Cannot read the folder' : error.message); process.exitCode = 1; });
}
module.exports = { read, run, choose, score, table };
