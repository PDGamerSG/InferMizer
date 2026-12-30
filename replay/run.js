'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { createHash } = require('node:crypto');
const { load, label } = require('../gateway/config');
const { budget, journal } = require('../gateway/budget');
const { start, prepare, highest } = require('../gateway/upstream');
const { transcript } = require('../gateway/shadow');
const { parsePairs } = require('../src/judge');
const { tally } = require('../src/compare');
const { failing } = require('../src/engine');
const { summarize, difference } = require('../src/performance');
const { decision } = require('../gateway/scorecards');
const { read, formats, unsafe } = require('./traces');
const { preflight } = require('./preflight');

const help = `Usage: node replay/run.js --traces FILE --config FILE --candidates NAME,NAME [options]

  --format NAME       Detect by default. Choose ${formats.join(', ')}
  --task-from FIELD   For example metadata.task, tags.queue, trace.name or model
  --task NAME         Use one task for all records
  --limit N           Sample at most N requests per task (default 60)
  --max-usd N         Total including earlier calls in this run (default 2)
  --out FILE          Private pairs file (default local-data/pairs.jsonl)
  --preflight         First send up to 3 examples of each kind of request to each candidate, and stop.
                      Finds refused settings, empty answers and cut answers. Fails if one does not work
  --count-copies      Count requests that differ only in numbers one by one
  --dry-run           Show tasks, hosts and highest cost without sending or writing
  --allow-remote      Allow sending requests outside this computer`;

const byKey = (_, value) => value && typeof value === 'object' && !Array.isArray(value) ?
  Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]])) : value;
const hash = value => createHash('sha256').update(JSON.stringify(value, byKey)).digest('hex');
const usd = micros => micros === null ? 'unknown' : '$' + (micros / 1e6).toFixed(6);
const limitsFor = (policy, comparisons) => ({ ...policy, alpha: 0.05 / comparisons });
const local = host => ['127.0.0.1', 'localhost', '[::1]'].includes(host);
const quote = name => "'" + name.replaceAll("'", "'\\''") + "'";

// Seeded hash order gives the same sample even if the file is sorted differently.
function sample(records, limit) {
  const tasks = new Map();
  for (const record of records) {
    const { task, request } = record;
    if (!tasks.has(task)) tasks.set(task, new Map());
    const group = tasks.get(task), id = hash([42, task, request]);
    if (!group.has(id)) group.set(id, record);
  }
  return [...tasks.values()].flatMap(group => [...group.keys()].sort().slice(0, limit).map(id => group.get(id)));
}

function plan(records, models) {
  const jobs = [];
  for (const record of records) {
    for (const model of models) {
      // Send a real ceiling even when neither the export nor the model set one.
      const sent = prepare(model, record.request);
      const body = sent.max_tokens == null && sent.max_completion_tokens == null ? { ...record.request, max_tokens: 4096 } : record.request;
      const bounded = prepare(model, body);
      const caps = [bounded.max_tokens, bounded.max_completion_tokens].filter(n => n !== undefined);
      if (caps.length !== 1 || !Number.isSafeInteger(caps[0]) || caps[0] <= 0) throw Error('Set one positive output limit per candidate');
      const most = highest(model, body);
      if (!Number.isSafeInteger(most)) throw Error('Call cost exceeds supported precision');
      const id = hash([record, model.name, model.target, model.settings, model.price]);
      jobs.push({ id, record, model, body, most });
    }
  }
  return jobs;
}

function pair({ id, record, model }, candidate) {
  const { date, employee, team, task, request, answer, input, output, cached, milliseconds, costMicros } = record;
  return { id, date, employee, team, task, currentModel: record.model, candidateModel: model.name,
    messages: transcript(request.messages), request, current: { ...answer, input, output, cached, milliseconds, costMicros }, candidate };
}

const failure = error => ({ text: '', error, input: null, output: null, milliseconds: null, costMicros: null });

async function call({ model, body, most }, timeout, secrets) {
  try {
    const reply = await start(model, body, { timeout, signal: new AbortController().signal, needed: true });
    for await (const _ of reply.output()) { /* Finish the gateway's usage collector. */ }
    const result = reply.result();
    if (unsafe(result, secrets)) return failure('Unsafe reply');
    // The recorded answer was complete, so a cut one is no equal answer.
    if (result.cut) result.error = 'Cut off at the token limit';
    // Judge needs a cost on every answer. An unmetered reply keeps the full upper bound.
    if (result.costMicros === null) return { ...result, costMicros: most, costUpperBound: true };
    return result;
  } catch (error) {
    return failure(error.reason ?? 'Call failed');
  }
}

function privateFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Choose a regular private output file');
  return true;
}

// A killed process leaves its PID. A live process owns the run and its one budget.
function lock(file) {
  if (privateFile(file)) {
    const pid = Number(fs.readFileSync(file, 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Invalid replay lock');
    try { process.kill(pid, 0); throw Error('Replay is running'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    fs.unlinkSync(file);
  }
  fs.writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 });
}

function resume(out, jobs, cap) {
  const file = out + '.started', spend = out + '.budget', planId = hash(jobs.map(job => job.id));
  const exists = privateFile(out), started = privateFile(file), saved = privateFile(spend);
  const temporary = privateFile(spend + '.tmp');
  if (!started) {
    if (exists || saved || temporary) throw Error('Choose a new output file or restore its replay files');
    fs.writeFileSync(file, planId + '\n', { flag: 'wx', mode: 0o600 });
  }
  const entries = fs.readFileSync(file, 'utf8'), end = entries.lastIndexOf('\n') + 1;
  const [previous, ...ids] = entries.slice(0, end).trimEnd().split('\n');
  if (previous !== planId || ids.length && !saved || ids.some((id, i) => id !== jobs[i]?.id)) throw Error('Replay inputs or state changed. Choose another output file');
  // No call starts before its complete marker is on disk.
  if (end < entries.length) fs.truncateSync(file, end);
  if (temporary) fs.unlinkSync(spend + '.tmp');
  if (!exists) fs.writeFileSync(out, '', { flag: 'wx', mode: 0o600 });
  for (const name of [out, file, ...(saved ? [spend] : [])]) fs.chmodSync(name, 0o600);
  const text = fs.readFileSync(out, 'utf8'), whole = text.slice(0, text.lastIndexOf('\n') + 1);
  const pairs = whole ? parsePairs(whole) : [], done = new Set(pairs.map(p => p.id)), sent = new Set(ids);
  if (pairs.some(p => !sent.has(p.id))) throw Error('Unexpected pairs in the replay file');
  const append = journal(out);
  // A provider may have charged for an interrupted call. Keep the full reservation.
  for (const job of jobs.slice(0, ids.length)) {
    if (!done.has(job.id)) {
      const lost = pair(job, failure('Interrupted'));
      append(lost);
      pairs.push(lost);
    }
  }
  // One budget for this file, even if the next invocation is on another day.
  const money = budget(spend, cap, () => new Date(0));
  return { pairs, money, next: ids.length, append, mark: id => fs.appendFileSync(file, id + '\n', { flush: true }) };
}

async function run(out, jobs, cap, config, secrets) {
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  lock(out + '.lock');
  try {
    const state = resume(out, jobs, cap), { pairs, money } = state;
    let stopped = false;
    async function worker() {
      while (!stopped && state.next < jobs.length) {
        const job = jobs[state.next], ticket = money.reserve(job.most);
        if (!ticket) return; // The last worker tries again after the other calls settle.
        state.mark(job.id);
        state.next++;
        const result = await call(job, config.timeoutSeconds * 1000, secrets);
        const item = pair(job, result);
        state.append(item);
        pairs.push(item);
        money.settle(ticket, result.costMicros);
        if (result.costMicros > job.most) throw Error('Provider exceeded the configured cost bound');
      }
    }
    const results = await Promise.allSettled(Array.from({ length: config.shadow.workers }, () =>
      worker().catch(error => { stopped = true; throw error; })));
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    return { pairs, spent: money.status().spentMicros };
  } finally { fs.unlinkSync(out + '.lock'); }
}

function report(pairs, jobs, models, policy, print, copies = 'one') {
  const groups = new Map(), comparisons = new Map();
  for (const { record: { task, model } } of jobs) {
    const key = JSON.stringify([task, model]);
    if (groups.has(key)) continue;
    groups.set(key, { task, model, list: [] });
    comparisons.set(task, (comparisons.get(task) ?? 0) + models.length);
  }
  for (const pair of pairs) groups.get(JSON.stringify([pair.task, pair.currentModel])).list.push(pair);
  let needsGrade = false;
  for (const { task, model, list } of groups.values()) {
    print(task + ' (recorded on ' + model + ')');
    const limits = limitsFor(policy, comparisons.get(task));
    const ranked = models.map(({ name }) => {
      const items = list.filter(p => p.candidateModel === name);
      const rows = tally(items, { copies }), sum = key => rows.reduce((n, row) => n + row[key], 0);
      const checked = sum('checked'), passed = sum('passed'), ungraded = sum('unscored');
      // Like the gateway, only known failures can prove a miss for one person.
      const people = new Map();
      for (const row of rows) {
        const person = people.get(row.employee) ?? { checked: 0, passed: 0 };
        person.checked += row.checked + row.unscored;
        person.passed += row.passed + row.unscored;
        people.set(row.employee, person);
      }
      const weak = failing([...people.values()], limits);
      const [stats] = summarize(items);
      const cost = stats?.currentStats.costPerThousand ?? null, candidateCost = stats?.candidateStats.costPerThousand ?? null;
      const median = difference(items.filter(p => !p.candidate.error).map(p => p.candidate.milliseconds).filter(Number.isFinite)).median;
      const known = stats?.priced > 0 && stats.priced + stats.candidateStats.failed === items.length;
      const status = !items.length ? 'No calls' : weak ? 'Below quality target for one person (' + weak.passed + ' of ' + weak.checked + ' at best)' :
        !known ? 'Cost unknown' :
        decision({ cost, candidateCost, pairs: checked + ungraded, passed, failed: checked - passed, critical: sum('critical') }, limits).status;
      needsGrade ||= ungraded > 0;
      const saving = known ? cost - candidateCost : null;
      return { approved: status === 'Recommend', repeated: sum('repeated'), saving, text: name + ' — ' + passed + ' of ' + (checked + ungraded) + ' passed, ' + (checked - passed) + ' failed, ' + ungraded +
        ' need a grade. ' + status + '. Per 1,000 requests ' + usd(candidateCost) + ' vs ' + usd(cost) + ' recorded, difference ' + usd(saving) +
        '. Median ' + (median === null ? 'unknown' : median + ' ms') + '. Failed calls ' + (stats?.candidateStats.failed ?? 0) };
    });
    ranked.sort((a, b) => b.approved - a.approved || (b.saving ?? -Infinity) - (a.saving ?? -Infinity));
    ranked.forEach((row, i) => print((i + 1) + '. ' + row.text));
    const copied = Math.max(...ranked.map(row => row.repeated));
    if (copied) print(copied + ' requests differ from another one only in numbers and do not count again. Use --count-copies if the number is the point of the task.');
  }
  if (needsGrade) print('Answers that need a grade differ from the recorded ones. Until a judge or a person decides, they count as not passed.');
}

async function main(args, { env = process.env, print = console.log } = {}) {
  const names = ['traces', 'config', 'candidates', 'task-from', 'task', 'format', 'limit', 'max-usd', 'out'];
  const flag = { type: 'boolean' };
  const { values: o } = parseArgs({ args, options: { help: flag, 'dry-run': flag, preflight: flag, 'count-copies': flag, 'allow-remote': flag,
    ...Object.fromEntries(names.map(name => [name, { type: 'string' }])) } });
  if (o.help) return print(help);
  if (!o.traces || !o.config || !o.candidates) throw Error('Give --traces, --config and --candidates');
  if (o.task !== undefined && (!label(o.task) || o['task-from'])) throw Error('Give one plain --task or --task-from');
  const limit = Number(o.limit ?? 60), dollars = o['max-usd'] ?? '2', cap = Math.round(Number(dollars) * 1e6);
  if (!Number.isSafeInteger(limit) || limit < 1 || !/^\d+(\.\d{1,6})?$/.test(dollars) || !Number.isSafeInteger(cap)) throw Error('Invalid --limit or --max-usd');
  const out = o.out ?? 'local-data/pairs.jsonl';
  if (/[\p{Cc}\p{Cf}]/u.test(out)) throw Error('Invalid output path');
  let config;
  try { config = load(o.config, env, { requireKeys: false }); }
  catch { throw Error('Cannot read or validate the gateway config'); }
  const secrets = [env.INFERMIZER_PSEUDONYM_KEY, ...[...config.providers.values()].map(p => p.key)].filter(Boolean);
  const models = o.candidates.split(',').map(name => config.models.get(name.trim()));
  if (models.includes(undefined) || new Set(models).size !== models.length) throw Error('Choose distinct candidates from the config');
  if (unsafe([out, ...models.map(m => [m.name, m.upstream, m.provider.url, m.settings])], secrets)) throw Error('Possible credential in configuration or output path');
  const hosts = [...new Set(models.map(model => new URL(model.provider.url).host))];
  print('Request destinations: ' + hosts.join(', '));
  if (!o['dry-run'] && !o['allow-remote'] && models.some(model => !local(new URL(model.provider.url).hostname))) throw Error('Add --allow-remote for hosts outside this computer');
  if (!o['dry-run'] && models.some(m => m.provider.key === undefined)) throw Error('Set the candidate provider key named in the config');
  if (models.some(m => m.price.until && m.price.until < new Date().toISOString().slice(0, 10))) throw Error('Update expired candidate prices');
  const { records, skipped } = read(fs.readFileSync(o.traces, 'utf8'), { format: o.format, task: o.task, taskFrom: o['task-from'], models: config.models, candidates: models, env, secrets, requireCost: true });
  const reasons = new Map();
  for (const { line, reason } of skipped) {
    if (!reasons.has(reason)) reasons.set(reason, []);
    reasons.get(reason).push(line);
  }
  for (const [reason, lines] of reasons) print('Skipped ' + lines.length + ' — ' + reason + ' (line ' + lines.join(', ') + ')');
  if (o.preflight && !o['dry-run']) {
    if (!records.length) throw Error('No record can be sent');
    const { broken, spent } = await preflight(records, models, { cap, timeout: config.timeoutSeconds * 1000, print });
    print('Charged at most ' + usd(spent));
    if (broken) throw Error('Fix the ' + (broken === 1 ? 'problem' : broken + ' problems') + ' above, then run the preflight again');
    return print('Every kind of request works. Run the same command without --preflight to compare the answers.');
  }
  const selected = sample(records, limit);
  const counts = new Map();
  for (const { task } of selected) counts.set(task, (counts.get(task) ?? 0) + 1);
  print(records.length + ' usable, ' + skipped.length + ' skipped. Sample after removing repeats:');
  for (const [task, total] of counts) print(task + ' — ' + total);
  const jobs = plan(selected, models);
  print(jobs.length + (jobs.length === 1 ? ' call' : ' calls') + '. Highest cost ' + usd(jobs.reduce((total, job) => total + job.most, 0)) + '. Limit ' + usd(cap));
  if (o['dry-run'] || !jobs.length) return;
  const { pairs, spent } = await run(out, jobs, cap, config, secrets);
  print(pairs.length + ' of ' + jobs.length + ' calls recorded. Charged or reserved ' + usd(spent));
  if (pairs.length < jobs.length) print('Cost limit reached. Repeat with a larger --max-usd to continue.');
  if (pairs.some(p => p.candidate.costUpperBound)) print('Missing provider usage. Candidate costs include full reservations for those answers.');
  report(pairs, jobs, models, config.policy, print, o['count-copies'] ? 'each' : 'one');
  if (pairs.length) print('Next, choose a separate local judge and replace MODEL.\nnode judge/run.js --pairs ' + quote(out) +
    ' --out ' + quote(out + '.graded.jsonl') + ' --model MODEL --url http://127.0.0.1:11434/v1');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { main, sample, limitsFor, report };
