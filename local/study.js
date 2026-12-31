'use strict';

// Compares several local models on one task file, one after the other, and decides with the rule for
// several candidates. docs/local-study.md holds the plan and the result.
const fs = require('node:fs');
const os = require('node:os');
const { parseArgs } = require('node:util');
const { runtimes, generate, models: installed } = require('./runtimes');
const { findSource, underLoad } = require('./power');
const { readTasks, correct, measure, usageRows, records } = require('./run');
const { analyze, lowerBound } = require('../src/engine');

const help = `Usage: node local/study.js --tasks FILE --models NAME,NAME --out FILE

Every model answers every request once. Prices are fixed in this file. Uses Ollama on this computer.
Answers and times go to the output file. --report FILE prints a saved result again.
`;
const fixed = { price: { input: 3, output: 15 }, kwhPrice: 0.09, hardwarePrice: 3000, years: 3, busyHours: 8, context: 8192, maxTokens: 256,
  current: 'Large hosted model (estimated cost)', employee: 'Local test', team: 'Evaluation' };

async function study(tasks, names, { ask, power, now = () => new Date(), print = console.log }) {
  const results = [];
  for (const model of names) {
    const answers = [], began = now();
    print(model + ': ' + tasks.length + ' requests');
    const call = async item => {
      const reply = await ask(model, item);
      if (item.id) answers.push({ id: item.id, text: reply.text, milliseconds: Math.round(reply.milliseconds ?? 0), right: !reply.cut && correct(reply.text, item.expected) });
      return reply;
    };
    const result = await measure(tasks, call, { progress: (done, all) => { if (done % 50 === 0) print('  ' + done + ' of ' + all); } });
    let next = 0;
    const watts = await power(() => ask(model, tasks[next++ % tasks.length]).catch(() => {}));
    results.push({ model, began: began.toISOString(), minutes: (now() - began) / 60000, watts, ...result, answers });
  }
  return { computer: (os.cpus()[0]?.model.trim() || 'unknown') + ', ' + Math.round(os.totalmem() / 2 ** 30) + ' GB', fixed, results };
}

/** The decisions of the rule. All models start on one day, so they share the 5% equally. */
function decide({ fixed: settings, results }) {
  const rows = results.flatMap(result => usageRows(result, { ...settings, model: result.model, watts: result.watts, date: '2026-12-31' }).map(row => ({ ...row,
    cost: Math.round(Number(row.costUsd) * 1e6), candidateCost: Math.round(Number(row.candidateUsd) * 1e6) })));
  if (results.every(result => result.examples)) rows.records = results.flatMap(result =>
    records(result, { ...settings, model: result.model, watts: result.watts, date: '2026-12-31' }));
  const { workloads } = analyze(rows);
  return rows.map(row => {
    const item = workloads.find(other => other.task === row.task && other.candidate === row.candidate);
    return { task: row.task, model: row.candidate, checked: item.checked, passed: item.passed, critical: item.critical, bound: lowerBound(item.passed, item.checked, item.penalty), status: item.status,
      hosted: item.cost / item.requests * 1000, local: item.candidateCost / item.requests * 1000, electricity: row.local.energy / row.requests * 1e9 };
  });
}

function table(result) {
  const pct = value => (value * 100).toFixed(1) + '%', usd = micros => '$' + (micros / 1e6).toFixed(4);
  return ['| Task | Model | Right answers | Critical mistakes | At least | Decision | Local cost of 1,000 | Hosted estimate |', '|---|---|---|---|---|---|---|---|',
    ...decide(result).map(row => `| ${row.task} | ${row.model} | ${row.passed} of ${row.checked} | ${row.critical} | ${pct(row.bound)} | ${row.status} | ${usd(row.local)} | ${usd(row.hosted)} |`)].join('\n') + '\n\n'
    + result.results.map(item => `${item.model}: ${item.minutes.toFixed(1)} minutes with the power measurement, median ${Math.round(item.p50)} ms, ${item.watts.toFixed(0)} W`).join('\n') + '\n';
}

async function main(args) {
  const string = { type: 'string' };
  const { values: o } = parseArgs({ args, options: { help: { type: 'boolean' }, tasks: string, models: string, out: string, report: string } });
  if (o.report) return void process.stdout.write(table(JSON.parse(fs.readFileSync(o.report, 'utf8'))));
  if (o.help || !o.tasks || !o.models || !o.out) return void process.stdout.write(help);
  if (fs.existsSync(o.out)) throw new Error('The output file exists. A finished run is not repeated until it looks better');
  const tasks = readTasks(fs.readFileSync(o.tasks, 'utf8')), names = o.models.split(','), url = runtimes.ollama.url, known = await installed('ollama', url);
  const missing = names.filter(name => !known.includes(name));
  if (missing.length) throw new Error('Not installed: ' + missing.join(', '));
  const source = await findSource();
  if (!source) throw new Error('Power cannot be measured here');
  const result = await study(tasks, names, { ask: (model, item) => generate('ollama', url, { model, context: fixed.context, maxTokens: fixed.maxTokens, ...item }),
    power: async work => { const found = await underLoad(source, work); if (!found) throw new Error('No power reading'); return found.watts; } });
  fs.writeFileSync(o.out, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write('\n' + table(result));
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { study, decide, table };
