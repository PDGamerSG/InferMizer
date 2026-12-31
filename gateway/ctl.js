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

// The checks file holds single answers and what its writer decided. The gateway gets the totals. On this way a no can
// never become a yes: only a decision that says yes, and that the checks confirm, is sent without a hold.
function fromChecks(text, { task, current, candidate }, after) {
  const checks = require('../src/checks'), { fold } = require('../src/engine'), { evidence } = require('../judge/run');
  const all = checks.parse(text), records = after ? all.filter(r => r.type !== 'check' || r.critical || r.date > after) : all, id = item => JSON.stringify([item.task, item.current, item.candidate]);
  const said = new Map(checks.decisions(all).map(item => [id(item), item])), wanted = item => task === undefined || fold(item.task) === fold(task), decided = checks.decide(records).filter(wanted);
  const alone = new Map(after ? checks.decide(all).map(item => [id(item), item.status]) : []);
  if (!decided.length && !after) throw new Error('The checks file has no answers' + (task === undefined ? '' : ' for the task ' + task));
  if ((current ?? candidate) !== undefined && decided.length > 1) throw new Error('The file has several tasks or models. Add --task, or leave out --current and --candidate');
  const items = evidence(decided).map((item, i) => {
    const own = said.get(id(item)), row = decided[i], name = { ...item, ...(current !== undefined && { current }), ...(candidate !== undefined && { candidate }) };
    // Unread answers are neither good nor bad. Sent as bad ones they would end a good switch.
    if (own && row.pending && !item.critical && row.status === 'More samples needed' && own.status !== 'Critical failure') return { item: name, wait: row.pending };
    // For the newer part, the checks decide again. What the checks cannot show stays.
    const no = !own ? 'The checks file names no decision' : ['Recommend', 'Cost unknown'].includes(own.status) || after && !own.veto && own.status === alone.get(id(item)) ? '' : own.status + (own.reason ? '. ' + own.reason : '');
    if (no) name.hold = no.slice(0, 200).trim();
    // A serious mistake that only the usage file shows blocks here too.
    if (own?.status === 'Critical failure' && !name.critical) Object.assign(name, { critical: 1, passed: Math.min(name.passed, name.checked - 1) });
    return { item: name, no, old: !own };
  });
  // Bad news first. Nothing after it may keep it from the gateway.
  return items.sort((a, b) => Number(Boolean(b.item.critical)) - Number(Boolean(a.item.critical)) || Number(Boolean(b.no)) - Number(Boolean(a.no)));
}
async function sendChecks(text, fields, port, env, print) {
  const { fold } = require('../src/engine'), same = (a, b) => ['task', 'current', 'candidate'].every(name => fold(a[name]) === fold(b[name]));
  const errors = [], queue = fromChecks(text, fields).map(one => ({ ...one })), { decisions = [] } = await send(port, 'status', env);
  // Candidates that were tested before still count, also when their checks are older.
  const renew = ({ item }, name, day) => {
    const fresh = fromChecks(text, { ...fields, task: item.task }, day).find(one => same(one.item, item)), compared = Math.max(item.compared ?? 1, fresh?.item.compared ?? 1);
    print(name + 'only checks from after ' + day + ' count, because the gateway ended the earlier ones.' + (fresh ? '' : ' There are none yet.'));
    return fresh && { ...fresh, item: { ...fresh.item, ...(compared > 1 && { compared }) }, again: true };
  };
  for (let one of queue) {
    const name = one.item.task + ', ' + one.item.current + ' to ' + one.item.candidate + ': ', day = decisions.find(other => same(other, one.item))?.after;
    // Old bad answers led to the reset. Sent again they would only renew it.
    if (!one.again && day && !(one.item.oldest > day)) one = renew(one, name, day);
    if (!one) continue;
    const { item, no, old, wait, again } = one;
    if (wait) { print(name + wait + (wait === 1 ? ' answer has' : ' answers have') + ' no result yet. Nothing was sent. Read them first.'); continue; }
    try {
      const { status, hold, saved, after } = await send(port, 'evidence', env, item);
      if (after && !again) {
        const fresh = renew(one, name, after);
        if (fresh) queue.push(fresh);
        continue;
      }
      if (saved === false) errors.push(name + 'the gateway could not save the result. Free its disk and send it again');
      print(name + item.passed + ' of ' + item.checked + ' good. ' + status + (hold ?? no ? '. ' + (no || hold) : ''));
      if (old) print('This file names no decision, so it approves nothing. Export the checks again with this version.');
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
