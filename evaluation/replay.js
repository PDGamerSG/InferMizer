'use strict';

const { createReadStream } = require('node:fs');
const { once } = require('node:events');
const { resolve, sep } = require('node:path');
const { createInterface } = require('node:readline');
const { trials, random, seed, limit } = require('./benchmark');
const { policy } = require('../src/engine');
const { delta } = require('../src/parity');

const orders = 1000;
const label = x => typeof x === 'string' && x.length > 0 && x.length <= 160 &&
  x === x.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x);

function valid({ task, question, model, score, cost_usd }) {
  return label(task) && label(model) && (label(question) || Number.isSafeInteger(question)) &&
    Number.isFinite(score) && score >= 0 && score <= 1 && Number.isFinite(cost_usd) && cost_usd >= 0;
}

// Sum the decimal prices at a common precision. A rounding error can create a false saving.
function addCost(model, price) {
  const [digits, exponent = 0] = String(price).split('e');
  const [whole, fraction = ''] = digits.split('.');
  const places = fraction.length - Number(exponent);
  const scale = Math.max(places, model.scale);
  model.cost = model.cost * 10n ** BigInt(scale - model.scale) +
    BigInt(whole + fraction) * 10n ** BigInt(scale - places);
  model.scale = scale;
}

// Retain only question IDs, one outcome per model and question, and total costs.
async function read(file, cut) {
  const tasks = new Map();
  const lines = createInterface({ input:createReadStream(file), crlfDelay:Infinity });
  let n = 0;
  for await (const line of lines) {
    n++;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error('Line ' + n + ' — invalid JSON'); }
    if (!row || !valid(row)) throw new Error('Line ' + n + ' — unknown format or invalid task, question, model, score or cost_usd');
    const { task, question, model, score, cost_usd } = row;
    if (!tasks.has(task)) tasks.set(task, { ids:new Map(), models:new Map() });
    const { ids, models } = tasks.get(task);
    if (!ids.has(question)) ids.set(question, ids.size);
    if (!models.has(model)) models.set(model, { name:model, values:[], passed:0, cost:0n, scale:0 });
    const entry = models.get(model), i = ids.get(question);
    if (entry.values[i] !== undefined) throw new Error('Line ' + n + ' — duplicate model result for question');
    entry.values[i] = Number(score >= cut);
    entry.passed += entry.values[i];
    addCost(entry, cost_usd);
  }
  if (!tasks.size) throw new Error('No question records');
  return tasks;
}

function compare(task, current, candidate, count, saving) {
  // A partial Fisher-Yates shuffle samples a fresh prefix without replacement.
  // Restart the seed for each pair so all comparisons use the same orders.
  const rand = random(), indices = Uint32Array.from({ length:count }, (_, i) => i);
  const results = trials(i => {
    const j = i + Math.floor(rand() * (count - i));
    const question = indices[j];
    indices[j] = indices[i];
    indices[i] = question;
    return current.values[question] * 2 + candidate.values[question];
  }, orders, Math.min(limit, count));
  const rules = Object.entries(results).map(([rule, { approval, median, p90 }]) => {
    const good = rule === 'Parity'
      ? 100 * (candidate.passed - current.passed) > -(100 * delta) * count
      : candidate.passed / count >= policy.threshold;
    return { rule, truth:good ? 'good' : 'bad', approval, badApproval:good ? 0 : approval,
      missedGood:good ? 1 - approval : 0, median, p90, savingUSD:good ? saving * approval : 0 };
  });
  return { task, current:current.name, candidate:candidate.name, questions:count,
    currentRate:current.passed / count, candidateRate:candidate.passed / count, rules };
}

async function replay(file, cut) {
  const tasks = await read(file, cut), pairs = [];
  for (const [task, { ids, models }] of tasks) {
    for (const model of models.values()) {
      if (model.values.length !== ids.size || model.values.includes(undefined)) {
        throw new Error('Each model in a task must cover the same questions');
      }
    }
    for (const current of models.values()) {
      for (const candidate of models.values()) {
        const scale = Math.max(current.scale, candidate.scale);
        const amount = m => m.cost * 10n ** BigInt(scale - m.scale);
        const difference = amount(current) - amount(candidate);
        if (difference <= 0n) continue;
        const saving = Number(difference + 'e-' + scale);
        if (!Number.isFinite(saving)) throw new Error('Total cost outside supported range');
        pairs.push(compare(task, current, candidate, ids.size, saving));
      }
    }
  }
  return { seed, orders, cut, delta, note:'Public questions cannot represent your own traffic.', pairs };
}

// Split only at commas in the top-level records array. JSON.parse checks the
// outer object and each record, including nested arrays and escaped strings.
async function* records(file) {
  let depth = 0, quoted = false, escape = false, inside = false;
  let prefix = '', buffer = '';
  for await (const chunk of createReadStream(file, { encoding:'utf8' })) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (escape) { escape = false; continue; }
      if (quoted && ch === '\\') { escape = true; continue; }
      if (ch === '"') quoted = !quoted;
      if (quoted) continue;
      if (inside && depth === 2 && (ch === ',' || ch === ']')) {
        yield JSON.parse(buffer + chunk.slice(start, i));
        buffer = '';
        start = i + 1;
        if (ch === ']') inside = false;
      } else if (depth === 1 && ch === '[') {
        const header = buffer + chunk.slice(start, i);
        if (/"records"\s*:\s*$/.test(header)) {
          if (prefix) throw new Error('Repeated records');
          prefix = header + '[]';
          buffer = '';
          start = i + 1;
          inside = true;
        }
      }
      if (ch === '[' || ch === '{') depth++;
      if (ch === ']' || ch === '}') depth--;
    }
    buffer += chunk.slice(start);
    if (buffer.length > 16 * 1024 * 1024) throw new Error('Oversized record');
  }
  if (!prefix || inside || !Array.isArray(JSON.parse(prefix + buffer).records)) throw new Error('Missing records');
}

async function convert(file) {
  const [bench, dataset, split, model, name] = resolve(file).split(sep).slice(-5);
  if (bench !== 'bench' || !name.endsWith('.json')) throw new Error('Expected bench/<dataset>/<split>/<model>/<timestamp>.json');
  try {
    for await (const item of records(file)) {
      const row = { task:dataset + '/' + split, question:item.index, model, score:item.score, cost_usd:item.cost };
      if (!valid(row)) throw new Error('Invalid record');
      if (!process.stdout.write(JSON.stringify(row) + '\n')) await once(process.stdout, 'drain');
    }
  } catch {
    throw new Error('Cannot read result format. Expected records with index, score and cost.');
  }
}

async function main(args) {
  if (args[0] === '--convert' && args.length > 1) {
    for (const file of args.slice(1)) await convert(file);
    return;
  }
  const [file, flag, value] = args;
  const cut = flag === '--cut' && value?.trim() ? Number(value) : 0.5;
  if (!file || file.startsWith('--') || (args.length !== 1 && !(args.length === 3 && flag === '--cut' && value.trim())) ||
      !(cut > 0 && cut <= 1)) throw new Error('Usage: node evaluation/replay.js file.jsonl [--cut 0.5] or --convert file.json ...');
  const data = await replay(file, cut);
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.code ? 'Cannot read input file' : error.message);
    process.exitCode = 1;
  });
}
