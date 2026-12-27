'use strict';

const fs = require('node:fs');

const { header, parse } = require("../src/usage");
const million = 1000000n;

function validLabel(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 &&
    value === value.trim() && !/^[=+@-]|[\x00-\x1f\x7f]/.test(value);
}

// Preserve six fractional digits of USD per million, then round once per group.
function rate(value) {
  if (!['string','number'].includes(typeof value) || !/^\d{1,9}(\.\d{1,6})?$/.test(String(value))) {
    throw new Error('Expected a nonnegative USD rate with up to six decimal places');
  }
  const [whole, fraction = ''] = String(value).split('.');
  return BigInt(whole) * million + BigInt(fraction.padEnd(6,'0'));
}

function parsePrices(prices) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) throw new Error('Expected a model pricing table');
  const table = new Map();
  for (const [model, config] of Object.entries(prices)) {
    if (!validLabel(model) || !config) throw new Error('Invalid model pricing entry');
    table.set(model, {
      input: rate(config.input), cachedInput: rate(config.cachedInput),
      output: rate(config.output), candidate: config.candidate
    });
  }
  return table;
}

function money(cost) {
  const micro = (cost + million / 2n) / million;
  return String(micro / million) + '.' + String(micro % million).padStart(6,'0');
}

function csvLabel(text) {
  return /[",]/.test(text) ? '"' + text.replaceAll('"','""') + '"' : text;
}

function convert(events, prices) {
  const table = parsePrices(prices);
  const teams = new Map(), groups = new Map();
  let line = 0;
  for (const text of events.split('\n')) {
    line++;
    if (!text.trim()) continue;
    const reject = reason => { throw new Error('Line ' + line + ' — ' + reason); };
    let event;
    try { event = JSON.parse(text); } catch { reject('Invalid JSON'); }
    const { date, employee, team, task, model, inputTokens, cachedInputTokens,
      outputTokens, reasoningTokens } = event || {};
    if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) {
      reject('Invalid UTC date');
    }
    if (![employee,team,task,model].every(validLabel)) reject('Invalid label');
    if (teams.has(employee) && teams.get(employee) !== team) reject('Employee has conflicting teams');
    teams.set(employee,team);
    const current = table.get(model);
    const candidate = current?.candidate;
    if (!table.has(candidate) || candidate === model) reject('Missing pricing or invalid candidate');
    if (![inputTokens,cachedInputTokens,outputTokens,reasoningTokens].every(n => Number.isSafeInteger(n) && n >= 0) ||
        cachedInputTokens > inputTokens || reasoningTokens > outputTokens) reject('Invalid token counts');

    const fields = [date,employee,team,task,model,candidate];
    const key = JSON.stringify(fields);
    const group = groups.get(key) ?? { fields, requests:0, cost:0n, estimate:0n };
    const cost = row => BigInt(inputTokens - cachedInputTokens) * row.input +
      BigInt(cachedInputTokens) * row.cachedInput + BigInt(outputTokens) * row.output;
    group.requests++;
    group.cost += cost(current);
    group.estimate += cost(table.get(candidate));
    groups.set(key,group);
  }
  if (!groups.size) throw new Error('No usage records');
  const lines = [header];
  for (const { fields, requests, cost, estimate } of groups.values()) {
    lines.push([...fields.map(csvLabel),requests,money(cost),money(estimate),0,0,0].join(','));
  }
  const csv = lines.join('\n') + '\n';
  parse(csv); // Enforce dashboard import limits before writing any output.
  return csv;
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error('Usage: node proxy/cost.js rates.json < usage.ndjson');
    let prices;
    try { prices = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); }
    catch { throw new Error('Cannot read the JSON pricing table'); }
    process.stdout.write(convert(fs.readFileSync(0,'utf8'),prices));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { convert };
