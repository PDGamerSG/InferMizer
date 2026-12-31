'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { parseArgs, isDeepStrictEqual } = require('node:util');
const { runtimes, address, detect, models, generate } = require('./runtimes');
const { findSource, underLoad } = require('./power');
const { localCost, hostedCost, tokenPrice, usd } = require('./cost');
const engine = require('../src/engine');
const checks = require('../src/checks');
const { hash } = require('../src/judge');
const { family } = require('../src/compare');
const { header, parse } = require('../src/usage');

const help = `Usage: node local/run.js [options]

Without --tasks, lists the model runtimes found on this computer.

  --tasks FILE           Labelled tasks, one JSON object per line
  --model NAME           Local model to test
  --runtime KIND         ollama, lmstudio or llamacpp (default ollama)
  --url URL              Runtime address, if not the default
  --allow-remote         Allow an address on another computer
  --current NAME         Hosted model in use today
  --current-price IN,OUT USD per million input and output tokens of that model
  --kwh-price USD        Electricity price per kWh
  --watts N              Power in watts. Without it, the power is measured, which takes up to 4 minutes on a Mac
  --hardware-price USD   Price of the computer, to include its cost
  --hardware-years N     Years of use (default 3)
  --busy-hours N         Hours of model work a day (default 2)
  --employee, --team     Labels for the usage row
  --context N            Context length in tokens (default 8192)
  --max-tokens N         Longest answer in tokens (default 512)
  --csv FILE             Write usage totals for spend
  --checks FILE          Write individual checks for approval
`;

function readTasks(text) {
  const seen = new Set();
  const tasks = text.split('\n').flatMap((line, i) => {
    if (!line.trim()) return [];
    let item;
    // Never repeat the line in an error, because it can hold private text.
    try { item = JSON.parse(line); } catch { throw new Error('Task line ' + (i + 1) + ' is not valid JSON'); }
    if (typeof item?.id !== 'string' || !item.id || seen.has(item.id) || typeof item.task !== 'string' || !item.task ||
        typeof item.prompt !== 'string' || !item.prompt || item.expected === undefined ||
        (item.critical !== undefined && typeof item.critical !== 'boolean')) {
      throw new Error('Task line ' + (i + 1) + ' needs a unique id, a task, a prompt and an expected answer');
    }
    seen.add(item.id);
    return [item];
  });
  if (!tasks.length) throw new Error('The task file is empty');
  return tasks;
}

function correct(text, expected) {
  if (typeof expected === 'string') return text.trim().toLowerCase() === expected.trim().toLowerCase();
  try { return isDeepStrictEqual(JSON.parse(text), expected); } catch { return false; }
}

function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] : null;
}

/**
 * Run each task once, in order. A failed call, a cut answer and a wrong answer all count as
 * failures. The model is loaded before measuring, and the loading time is reported separately.
 */
async function measure(tasks, ask, { now = () => performance.now(), progress = () => {} } = {}) {
  const warm = await ask({ prompt: 'Reply with OK.', maxTokens: 5 });
  const examples = [], groups = new Map(), times = [], speeds = [], failures = [];
  for (const [i, item] of tasks.entries()) {
    if (!groups.has(item.task)) groups.set(item.task, { task: item.task, requests: 0, checked: 0, passed: 0, critical: 0, input: 0, output: 0, seconds: 0 });
    const group = groups.get(item.task), began = now();
    let reply, reason = '';
    try {
      reply = await ask(item);
      if (reply.cut) reason = 'cut off';
      else if (!correct(reply.text, item.expected)) reason = 'wrong answer';
    } catch { reason = 'call failed'; }
    const elapsed = now() - began;
    examples.push({ task: item.task, id: hash(JSON.stringify([item.id, item.prompt, item.expected, reply?.text])),
      family: hash(family(item.prompt)), outcome: reason ? 'fail' : 'pass',
      critical: Boolean(reason && item.critical), input: reply?.input ?? 0, output: reply?.output ?? 0, seconds: elapsed / 1000 });
    group.requests++;
    group.checked++;
    group.seconds += elapsed / 1000;
    if (reply) {
      group.input += reply.input;
      group.output += reply.output;
      times.push(elapsed);
      if (reply.speed) speeds.push(reply.speed);
    }
    if (reason) {
      failures.push({ id: item.id, reason, critical: item.critical === true });
      if (item.critical) group.critical++;
    } else group.passed++;
    progress(i + 1, tasks.length);
  }
  return { groups: [...groups.values()], examples, failures, loading: warm.loading / 1000,
    p50: percentile(times, 0.5), p95: percentile(times, 0.95), speed: percentile(speeds, 0.5) };
}

function price(text) {
  const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(text || '');
  if (!match) throw new Error('Give --current-price as two numbers, such as 3,15');
  return { input: Number(match[1]), output: Number(match[2]) };
}

function number(options, name, fallback) {
  if (options[name] === undefined) return fallback;
  const value = Number(options[name]);
  if (!options[name].trim() || !Number.isFinite(value) || value < 0) throw new Error('--' + name + ' needs a number of 0 or more');
  return value;
}

const quote = text => /[",]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;

function usageRows(result, settings) {
  return result.groups.map(group => {
    const local = localCost({ seconds: group.seconds, watts: settings.watts, kwhPrice: settings.kwhPrice,
      hardwarePrice: settings.hardwarePrice, years: settings.years, busyHours: settings.busyHours });
    return { date: settings.date, employee: settings.employee, team: settings.team, task: group.task,
      current: settings.current, candidate: settings.model, requests: group.requests,
      costUsd: usd(hostedCost(group, settings.price)), candidateUsd: usd(local.total), local,
      checked: group.checked, passed: group.passed, critical: group.critical };
  });
}

// Allocate the measured cost by elapsed time and the hosted estimate by tokens.
// Round cumulative costs so even a fraction of a micro is counted only once.
function records(result, settings) {
  const { date, current, model: candidate, employee, team } = settings, totals = new Map();
  return result.examples.map(({ task, id, family, outcome, critical, input, output, seconds }) => {
    const total = totals.get(task) ?? { cost: 0, local: 0 };
    const add = (key, amount) => {
      const before = Math.ceil(total[key] - 1e-6);
      total[key] += amount * 1e6;
      return Math.ceil(total[key] - 1e-6) - before;
    };
    totals.set(task, total);
    return { type: 'check', v: 1, id: hash(JSON.stringify([task, current, candidate, id])), family, date, employee, team, task, current, candidate,
      outcome, critical, basis: 'rule', sure: true, costMicros: add('cost', hostedCost({ input, output }, settings.price)),
      candidateCostMicros: add('local', localCost({ ...settings, seconds }).total) };
  });
}

function toCSV(rows) {
  const text = [header, ...rows.map(row => [row.date, row.employee, row.team, row.task, row.current, row.candidate,
    row.requests, row.costUsd, row.candidateUsd, row.checked, row.passed, row.critical].map(value => quote(String(value))).join(','))].join('\n') + '\n';
  // The dashboard's own importer checks every label and amount before anything is written.
  return { text, parsed: parse(text) };
}

async function main(args) {
  const string = { type: 'string' };
  const { values: options } = parseArgs({ args, options: { help: { type: 'boolean' }, 'allow-remote': { type: 'boolean' },
    ...Object.fromEntries(['tasks', 'model', 'runtime', 'url', 'current', 'current-price', 'kwh-price', 'watts', 'hardware-price',
      'hardware-years', 'busy-hours', 'employee', 'team', 'context', 'max-tokens', 'csv', 'checks'].map(name => [name, string])) } });
  if (options.help) return void process.stdout.write(help);
  const cpu = os.cpus()[0]?.model.trim() || 'unknown processor';
  console.log('Computer: ' + cpu + ', ' + Math.round(os.totalmem() / 2 ** 30) + ' GB memory');
  if (!options.tasks) {
    const found = await detect();
    for (const { name, url, models: list } of found) console.log(name + ' at ' + url + ': ' + (list.join(', ') || 'no models installed'));
    if (!found.length) console.log('No model runtime is running. Start Ollama, LM Studio or a llama.cpp server.');
    return;
  }
  const kind = options.runtime ?? 'ollama';
  if (!Object.hasOwn(runtimes, kind)) throw new Error('Unknown runtime. Use ollama, lmstudio or llamacpp');
  if (!options.model || !options.current) throw new Error('Give both --model and --current');
  const url = address(options.url ?? runtimes[kind].url, options['allow-remote']);
  const settings = { model: options.model, current: options.current, price: price(options['current-price']),
    kwhPrice: number(options, 'kwh-price'), hardwarePrice: number(options, 'hardware-price', 0),
    years: number(options, 'hardware-years', 3), busyHours: number(options, 'busy-hours', 2),
    employee: options.employee ?? 'Local test', team: options.team ?? 'Evaluation', date: new Date().toISOString().slice(0, 10) };
  if (settings.kwhPrice === undefined) throw new Error('Give --kwh-price, the electricity price per kWh in USD');
  const context = number(options, 'context', 8192), maxTokens = number(options, 'max-tokens', 512);
  const tasks = readTasks(fs.readFileSync(options.tasks, 'utf8'));
  let available;
  try { available = await models(kind, url); } catch { throw new Error(runtimes[kind].name + ' did not answer at ' + url + '. Start it and try again'); }
  if (!available.includes(settings.model)) throw new Error('Model not installed. Available: ' + (available.join(', ') || 'none'));

  const fixed = number(options, 'watts');
  // A remote computer's power cannot be read from here.
  const source = fixed === undefined && !options['allow-remote'] ? await findSource() : null;
  if (!source && fixed === undefined) throw new Error('Power cannot be measured here. Give --watts');
  const ask = item => generate(kind, url, { model: settings.model, context, maxTokens, ...item });
  const result = await measure(tasks, ask, {
    progress: (done, total) => { if (process.stderr.isTTY) process.stderr.write('\r' + done + ' of ' + total); } });
  if (process.stderr.isTTY) process.stderr.write('\n');
  let power;
  if (source) {
    console.log('Measuring power while the model repeats the tasks. This can take 4 minutes.');
    let next = 0;
    power = await underLoad(source, () => ask(tasks[next++ % tasks.length]).catch(() => {}));
    if (!power) throw new Error('The power could not be measured. Give --watts');
  }
  settings.watts = fixed ?? power.watts;
  const rows = usageRows(result, settings), { text } = toCSV(rows);
  const file = checks.file(records(result, settings), [], { writer: 'scorer', made: new Date().toISOString() }), decisions = checks.decide(checks.parse(file));

  console.log('Model: ' + settings.model + ' on ' + runtimes[kind].name + ', loaded in ' + result.loading.toFixed(1) + ' s');
  console.log('Response time: median ' + Math.round(result.p50) + ' ms, 95th percentile ' + Math.round(result.p95) + ' ms'
    + (result.speed ? ', ' + result.speed.toFixed(0) + ' tokens a second' : ''));
  console.log('Power: ' + settings.watts.toFixed(1) + ' W, ' + (source ? 'measured (' + source.name + ', ' + power.readings + ' readings, other programs included)' : 'as given'));
  for (const [i, row] of rows.entries()) {
    const item = decisions.find(item => item.task === row.task);
    console.log('\n' + row.task + ': ' + item.status);
    console.log('  Passed ' + engine.showCount(item.passed) + ' of ' + item.checked + ', at least ' + (item.bound * 100).toFixed(1) + '% supported, ' + row.critical + ' critical');
    if (item.repeated) console.log('  ' + engine.repeats);
    if (item.reason === 'recent') console.log('  ' + engine.wait(item));
    console.log('  Cost per 1,000 requests: ' + settings.current + ' $' + (Number(row.costUsd) / row.requests * 1000).toFixed(4)
      + ' (estimated), local $' + (row.local.total / row.requests * 1000).toFixed(4)
      + (settings.hardwarePrice ? ' (electricity $' + (row.local.energy / row.requests * 1000).toFixed(4) + ', hardware $' + (row.local.hardware / row.requests * 1000).toFixed(4) + ')' : ' (electricity only)'));
    console.log('  Price for the gateway: $' + tokenPrice(result.groups[i], row.local.total) + ' per million input or output tokens');
  }
  if (result.failures.length) console.log('\nFailed: ' + result.failures.map(f => f.id + ' (' + f.reason + (f.critical ? ', critical' : '') + ')').join(', '));
  if (options.checks) {
    fs.writeFileSync(options.checks, file, { flag: 'wx', mode: 0o600 });
    console.log('Open ' + options.checks + ' with Add checks.');
  }
  if (options.csv) {
    fs.writeFileSync(options.csv, text, { flag: 'wx' });
    console.log('\nWrote ' + options.csv + '. Daily totals show spend only.');
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { readTasks, correct, measure, usageRows, records, toCSV, price };
