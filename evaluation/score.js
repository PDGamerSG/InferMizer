'use strict';

const { isDeepStrictEqual } = require('node:util');
const { createInterface } = require('node:readline');

const { writeFileSync } = require('node:fs');
const { parseArgs } = require('node:util');
const checks = require('../src/checks');
const { hash } = require('../src/judge');
const { family } = require('../src/compare');
const { assess } = require('../src/parity');

const header = 'date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical';

function validate(ok, message) {
  if (!ok) throw new Error(message);
}

function label(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 80 &&
    value === value.trim() && !/^[=+@-]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
}

function micros(amount) {
  // Require decimal strings so model costs never pass through floating point.
  validate(typeof amount === 'string' && /^\d{1,10}(?:\.\d{1,6})?$/.test(amount), 'invalid USD amount');
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

function dollars(value) {
  return (value / 1000000n) + '.' + String(value % 1000000n).padStart(6, '0');
}

function validJSONValue(value, depth = 0) {
  if (depth > 64) return false;
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
  if (value && typeof value === 'object') {
    return Object.values(value).every(child => validJSONValue(child, depth + 1));
  }
  return value !== undefined;
}

function quote(text) {
  return /[",]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// Input contract: one distinct, independently labeled example per JSON line.
// Keep only IDs, labels and aggregate counts after each comparison.
async function evaluate(lines, records) {
  const seen = new Set();
  const teams = new Map();
  const groups = new Map();
  let lineNumber = 0;
  let total = 0n;
  for await (const line of lines) {
    lineNumber++;
    if (!line.trim()) continue;
    try {
      let pair;
      try { pair = JSON.parse(line); }
      catch { throw new Error('invalid JSON'); }
      validate(pair && typeof pair === 'object' && !Array.isArray(pair), 'expected a paired record');
      const { id, date, employee, team, task, current, candidate, critical } = pair;
      validate([id, employee, team, task, current, candidate].every(label), 'invalid ID or label');
      validate(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
        Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date), 'invalid date');
      validate(current !== candidate, 'models must differ');
      validate(typeof critical === 'boolean', 'expected boolean critical flag');
      validate(!seen.has(id), 'duplicate example ID');
      seen.add(id);
      const personDay = JSON.stringify([employee, date]);
      validate(!teams.has(personDay) || teams.get(personDay) === team, 'inconsistent employee team');
      teams.set(personDay, team);
      for (const field of ['expected', 'current_result', 'candidate_result']) {
        validate(Object.hasOwn(pair, field) && validJSONValue(pair[field]), 'invalid or missing result');
      }
      const key = JSON.stringify([date, employee, task, current]);
      if (!groups.has(key)) {
        validate(groups.size < 50000, 'too many daily workloads');
        groups.set(key, { date, employee, team, task, current, candidate, cost: 0n, candidateCost: 0n,
          bothPass: 0, bothFail: 0, gains: 0, regressions: 0, critical: 0 });
      }
      const row = groups.get(key);
      validate(row.candidate === candidate, 'conflicting candidates for one daily workload');
      const baselineCost = micros(pair.cost_usd);
      const trialCost = micros(pair.candidate_usd);
      total += baselineCost + trialCost;
      row.cost += baselineCost;
      row.candidateCost += trialCost;
      validate(total <= BigInt(Number.MAX_SAFE_INTEGER) && row.cost < 10n**15n && row.candidateCost < 10n**15n,
        'cost exceeds safe range');
      const baselineOK = isDeepStrictEqual(pair.expected, pair.current_result);
      const candidateOK = isDeepStrictEqual(pair.expected, pair.candidate_result);
      if (baselineOK && candidateOK) row.bothPass++;
      else if (baselineOK) row.regressions++;
      else if (candidateOK) row.gains++;
      else row.bothFail++;
      if (!candidateOK && critical) row.critical++;
      if (records) {
        const request = pair.messages ?? pair.prompt ?? pair.request;
        records.push({ type: 'check', v: 1, date, employee, team, task, current, candidate,
          id: hash(JSON.stringify([id, task, current, candidate, request, pair.current_result, pair.candidate_result])),
          family: hash(request === undefined ? id : family(request)),
          outcome: candidateOK ? 'pass' : 'fail', critical: !candidateOK && critical, basis: 'rule', sure: true,
          costMicros: Number(baselineCost), candidateCostMicros: Number(trialCost) });
      }
    } catch (error) {
      // JSON parser diagnostics can echo private text. Only our static errors leave the process.
      throw new Error('Line ' + lineNumber + ' — ' + error.message);
    }
  }
  validate(groups.size, 'No evaluation records');
  return Array.from(groups.values(), ({ cost, candidateCost, ...group }) => ({
    ...group, cost_usd: dollars(cost), candidate_usd: dollars(candidateCost),
    checked: group.bothPass + group.bothFail + group.gains + group.regressions,
    passed: group.bothPass + group.gains
  }));
}

function csv(groups) {
  const lines = groups.map(row => [
    row.date, ...[row.employee, row.team, row.task, row.current, row.candidate].map(quote),
    row.checked, row.cost_usd, row.candidate_usd, row.checked, row.passed, row.critical
  ].join(','));
  const output = [header, ...lines].join('\n') + '\n';
  validate(Buffer.byteLength(output) <= 8 * 1024 * 1024, 'CSV exceeds 8 MiB');
  return output;
}

function* demo() {
  for (const task of ['Ticket routing', 'Invoice extraction', 'Account changes']) {
    for (let i = 1; i <= 100; i++) {
      const critical = task === 'Account changes';
      const fail = task === 'Invoice extraction' ? i <= 10 : i === 1;
      const expected = { record: i, accepted: i % 2 === 0 };
      const wrong = { record: i, accepted: !expected.accepted };
      yield JSON.stringify({
        id: task + i, date: '2026-12-01', employee: 'Operator 1', team: 'Operations', task,
        current: 'Demo Large', candidate: 'Demo Small', cost_usd: '0.025', candidate_usd: '0.005',
        expected, current_result: i === 2 ? wrong : expected, candidate_result: fail ? wrong : expected,
        critical
      });
    }
  }
}

// Keep the daily rows intact. Report the same full-workload test beside each day.
function report(rows) {
  const totals = new Map();
  const key = r => JSON.stringify([r.employee, r.task, r.current, r.candidate]);
  for (const row of rows) {
    const id = key(row);
    if (!totals.has(id)) totals.set(id, { bothPass:0, bothFail:0, gains:0, regressions:0 });
    const counts = totals.get(id);
    for (const field of Object.keys(counts)) counts[field] += row[field];
  }
  for (const [id, counts] of totals) totals.set(id, assess(counts));
  return rows.map(row => ({ ...row, parity:totals.get(key(row)) }));
}

const help = `Score answers with one known correct result, such as a queue or a number.

  node evaluation/score.js --checks checks.jsonl < answers.jsonl > usage.csv

  --checks FILE   Also write the checks file. Open usage.csv in the workspace, then this file with Add checks
  --report        Print a JSON summary for each day instead of the CSV
  --demo          Use 300 invented answers instead of a file
  --help          Show this text

Each line of answers.jsonl is one request with both results. The fields are in evaluation/README.md.
For written answers without one correct result, use the page start.html or the judge.`;

async function main(args) {
  const { values } = parseArgs({ args, options: { help: { type: 'boolean' }, demo: { type: 'boolean' }, report: { type: 'boolean' }, checks: { type: 'string' } } });
  if (values.help) return console.log(help);
  const lines = values.demo ? demo() : createInterface({ input: process.stdin, crlfDelay: Infinity });
  const records = values.checks ? [] : undefined, rows = await evaluate(lines, records);
  const output = values.report ? JSON.stringify(report(rows), null, 2) + '\n' : csv(rows);
  if (records) {
    const text = checks.file(records, [], { writer: 'scorer', made: new Date().toISOString() });
    checks.parse(text);
    writeFileSync(values.checks, text, { flag: 'wx', mode: 0o600 });
  }
  process.stdout.write(output);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { evaluate, csv, demo };
