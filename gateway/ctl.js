'use strict';

// Controls a running gateway on this computer. The admin token comes from the environment.
const fs = require('node:fs');
const { parseArgs } = require('node:util');

const help = `Usage: node gateway/ctl.js COMMAND [options]

  status                                   Spend, copies, active switches and measured savings
  alerts                                   Open and recently resolved alerts
  scorecards                               Automatic results for each task
  log                                      The last switches and rollbacks
  promote  --task --current --candidate    Start a gradual switch. Add --override REASON to skip the rule
  rollback --task --current                Send all traffic back. Add --reason TEXT
  evidence --checks FILE                   Send the checks file of First decision or the judge. Add --task if it has several
                                           tasks. Add --current and --candidate if the gateway uses other model names
  evidence --file FILE                     Send reviewed totals from a JSON file
  clear    --task --current --candidate --reason   Accept that a critical failure is solved

Set INFERMIZER_ADMIN_TOKEN. Use --port if the gateway does not use 8788, and --json for the full reply.
`;

/**
 * The checks file holds single answers and what its writer decided. The gateway gets the totals. On this way a no can never
 * become a yes. What only the writer knows goes out first and whatever the dates. Dates matter only for the rest: after a
 * reset, the checks from later days decide again. Returns one function for each pair of models: `(after) => what to send`.
 */
function fromChecks(text, { task, current, candidate }) {
  const checks = require('../src/checks'), engine = require('../src/engine'), { fold } = engine, { evidence } = require('../judge/run'), { createHash } = require('node:crypto');
  const all = checks.parse(text), id = item => JSON.stringify([item.task, item.current, item.candidate]), said = new Map(checks.decisions(all).map(item => [id(item), item]));
  const wanted = item => task === undefined || fold(item.task) === fold(task), whole = checks.decide(all).filter(wanted);
  if (!whole.length) throw new Error('The checks file has no answers' + (task === undefined ? '' : ' for the task ' + task));
  if ((current ?? candidate) !== undefined && whole.length > 1) throw new Error('The file has several tasks or models. Add --task, or leave out --current and --candidate');
  const named = item => ({ ...item, ...(current !== undefined && { current }), ...(candidate !== undefined && { candidate }) });
  // The same checks with another decision are other news. Without this, a corrected no would stay for ever.
  const held = (item, no) => ({ ...item, hold: no.slice(0, 200).trim(), ...(item.digest && { digest: createHash('sha256').update(item.digest + no).digest('hex') }) });
  const bad = item => /^(Below quality target|Recent failures|Model ending)/.test(item.hold ?? '') || ['Below quality target', 'Recent failures', 'Model ending'].includes(item.status);
  const list = whole.map(row => {
    const own = said.get(id(row)), [total] = evidence([row]), words = own && own.status + (own.reason ? '. ' + own.reason : ''), first = Boolean(row.critical || own?.veto);
    // Candidates that were tested before still count, also when their checks are older.
    const tries = item => { const compared = Math.max(total.compared ?? 1, item.compared ?? 1); return { ...item, ...(compared > 1 && { compared }) }; };
    return { item: named(total), first, take(after) {
      if (first) {
        const serious = own?.veto && own.status === 'Critical failure' && !total.critical;
        const item = serious ? { ...total, critical: 1, passed: Math.min(total.passed, total.checked - 1) } : total;
        return { item: named(own?.veto ? held(item, words) : item), no: own?.veto ? words : 'A serious mistake blocks this task' };
      }
      const records = all.filter(r => r.type !== 'check' || !after || r.date > after), part = list => checks.decide(list).find(item => id(item) === id(row)), found = part(records);
      if (!found) return { none: true };
      // Unread answers are neither good nor bad. Sent as bad ones they would end a good switch. If there is a yes even with
      // every one of them bad, nobody needs to wait.
      const sure = engine.decide({ ...found, views: undefined, unknownCost: false, ...(found.unknownCost && { cost: 1e6, candidateCost: 0 }) }).status === 'Recommend';
      const graded = found.pending && !sure ? part(records.filter(r => r.outcome !== 'ungraded')) : found;
      const item = graded && tries(evidence([graded])[0]);
      if (found.pending && !sure && !(graded && bad({ ...graded, hold: item.hold }))) return { wait: found.pending };
      if (!own && !bad({ ...graded, hold: item.hold })) return { old: true };
      // For the newer part the checks decide again. “On hold” means that the page wants something first.
      const no = !own || ['Recommend', 'Cost unknown'].includes(own.status) || after && own.status !== 'On hold' ? '' : words;
      return { item: named(no ? held(item, no) : item), no };
    } };
  });
  // Bad news first. Nothing after it may keep it from the gateway.
  return list.sort((a, b) => Number(b.first) - Number(a.first) || Number(Boolean(b.item.critical)) - Number(Boolean(a.item.critical)));
}
async function sendChecks(text, fields, port, env, print) {
  const { fold } = require('../src/engine'), same = (a, b) => ['task', 'current', 'candidate'].every(name => fold(a[name]) === fold(b[name]));
  const errors = [], queue = fromChecks(text, fields).map(one => ({ one })), { decisions = [] } = await send(port, 'status', env);
  for (const { one, since } of queue) {
    const name = one.item.task + ', ' + one.item.current + ' to ' + one.item.candidate + ': ', reset = since ?? decisions.find(other => same(other, one.item))?.after;
    // Old bad answers led to the reset. Sent again they would only renew it.
    const day = !one.first && reset && !(one.item.oldest > reset) ? reset : undefined, { item, no, old, wait, none } = one.take(day);
    if (day) print(name + 'only checks from after ' + day + ' count, because the gateway ended the earlier ones.' + (none ? ' There are none yet.' : ''));
    if (none) continue;
    if (wait) { print(name + wait + (wait === 1 ? ' answer has' : ' answers have') + ' no result yet. Nothing was sent. Read them first.'); continue; }
    if (old) { print(name + 'the checks file names no decision, so it approves nothing. Nothing was sent. Export the checks again with this version.'); continue; }
    try {
      const { status, hold, saved, after } = await send(port, 'evidence', env, item);
      if (after && !since) { queue.push({ one, since: after }); continue; }
      if (saved === false) errors.push(name + 'the gateway could not save the result. Free its disk and send it again');
      print(name + item.passed + ' of ' + item.checked + ' good. ' + status + (no || hold ? '. ' + (no || hold) : ''));
      if (status === 'Recommend' && !no && saved !== false) print('Start the switch with:\nnode gateway/ctl.js promote --task ' + quoted(item.task) + ' --current ' + quoted(item.current) + ' --candidate ' + quoted(item.candidate) + (port === '8788' ? '' : ' --port ' + port));
    } catch (error) { errors.push(name + error.message); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}
const quoted = text => "'" + String(text).replaceAll("'", "'\\''") + "'";

const usd = micros => (micros < 0 ? '-$' : '$') + (Math.abs(micros) / 1e6).toFixed(4);
const share = value => Math.round(value * 100) + '%';

const views = {
  status: ({ requests, failed, fallbacks, writeErrors, openAlerts, shadow, budget, routes, costs, logWritable, lastBack, decisions = [] }) => [
    `${requests} requests, ${failed} failed, ${fallbacks} answered by the current model after a failure`,
    `Copies: ${shadow.completed} compared, ${usd(budget.spentMicros)} of ${usd(budget.capMicros)} spent today`,
    `${openAlerts} open alerts`,
    ...(shadow.setupErrors ? [`Check the setup: ${shadow.setupErrors} copies refused, last ${shadow.problem}`] : []),
    ...(writeErrors ? [`Check the disk: ${writeErrors} failed writes`] : []),
    ...(logWritable === false ? ['Cannot write rollouts.jsonl. Candidate traffic is paused.'] : []),
    ...decisions.filter(item => item.hold).map(item => item.task + ' (' + item.candidate + ') on hold — ' + item.hold),
    ...routes.map(route => `${route.task}: ${share(route.share)} on ${route.candidate} instead of ${route.current}, ${route.state}. ${route.note ?? ''}`.trim()),
    ...(routes.length ? [] : ['No switch is running. The last changes: node gateway/ctl.js log']),
    ...(lastBack && !routes.some(route => route.task === lastBack.task && route.current === lastBack.current) ? ['Last way back: ' + lastBack.task + ', ' + lastBack.at.slice(0, 10) + '. ' + lastBack.reason] : []),
    ...costs.filter(row => row.savingMicros !== undefined).map(row => `${row.task}: ${row.requests} answers from ${row.served} cost ${usd(row.costMicros)}, ` +
      (row.savingMicros === null ? 'saving not known yet' : row.savingMicros < 0 ? usd(-row.savingMicros) + ' more than ' + row.asked : usd(row.savingMicros) + ' less than ' + row.asked))],
  alerts: ({ alerts }) => alerts.map(a => `${a.at}  ${a.open ? a.level : 'resolved'}  ${a.kind}  ${a.text}`),
  scorecards: ({ scorecards }) => scorecards.map(card => `${card.task}, ${card.current} to ${card.candidate}: ${card.passed} of ${card.pairs} passed, ${card.unscored} not graded. ${card.status}`),
  log: ({ rollouts }) => rollouts.map(entry => `${entry.at}  ${entry.action} ${share(entry.share)}  ${entry.task}  ${entry.override ?? entry.reason ?? entry.evidence}`)
};

async function send(port, path, env, body) {
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api/${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: 'Bearer ' + env.INFERMIZER_ADMIN_TOKEN, ...(body && { 'content-type': 'application/json' }) }, ...(body && { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
  } catch { throw new Error('No gateway answers on port ' + port); }
  const reply = await response.json();
  if (!response.ok) throw new Error(reply.error?.message ?? 'Status ' + response.status);
  return reply;
}

async function main(args, { env = process.env, print = console.log } = {}) {
  const { values, positionals: [command] } = parseArgs({ args, allowPositionals: true, options: { help: { type: 'boolean' }, json: { type: 'boolean' }, port: { type: 'string', default: '8788' },
    ...Object.fromEntries(['task', 'current', 'candidate', 'override', 'reason', 'split', 'file', 'checks'].map(name => [name, { type: 'string' }])) } });
  if (values.help || !command) return print(help);
  const { help: _, json, port, file, checks, ...fields } = values;
  const change = ['promote', 'rollback', 'evidence', 'clear'].includes(command);
  if (!change && !Object.hasOwn(views, command)) throw new Error('Unknown command. Use --help');
  if (!/^\d{1,5}$/.test(port)) throw new Error('--port must be a number');
  if (!env.INFERMIZER_ADMIN_TOKEN) throw new Error('Set the environment variable INFERMIZER_ADMIN_TOKEN');
  if (command === 'evidence' && !file && !checks) throw new Error('Give --checks with a checks file, or --file with totals');
  if (command === 'evidence' && checks) {
    await sendChecks(fs.readFileSync(checks, 'utf8'), fields, port, env, print);
    return;
  }
  const body = change && JSON.stringify(file ? { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...fields } : fields);
  const reply = await send(port, command === 'log' ? 'rollouts' : command, env, body);
  if (json) return print(JSON.stringify(reply, null, 2));
  if (!change) return print(views[command](reply).join('\n') || 'Nothing yet');
  print(command === 'promote' ? `Started at ${share(reply.share)}` : command === 'rollback' ? 'Rolled back. All traffic uses the current model' : 'Saved. Status: ' + reply.status);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
