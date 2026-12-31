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
  evidence --file FILE                     Send reviewed results from a JSON file
  statement --checks FILE                  Send what First decision or the judge decided, from the checks file. A no stops the switch.
                                           Add --task, and --current and --candidate if the gateway uses other names
  clear    --task --current --candidate --reason   Accept that a critical failure is solved. Add --writer to lift another no

Set INFERMIZER_ADMIN_TOKEN. Use --port if the gateway does not use 8788, and --json for the full reply.
`;

// Tells the gateway what the page, the judge or the scorer decided. It can stop a switch and take back an earlier no. It
// cannot start one, and it sends no counts.
async function sendStatements(text, { task, current, candidate }, port, env, print) {
  const checks = require('../src/checks'), { fold } = require('../src/engine'), errors = [];
  const list = checks.statements(checks.parse(text)).filter(one => task === undefined || fold(one.task) === fold(task));
  if (!list.length) throw new Error('The checks file has no answers' + (task === undefined ? '' : ' for the task ' + task));
  if ((current ?? candidate) !== undefined && new Set(list.map(one => [one.task, one.current, one.candidate].join('\n'))).size > 1) throw new Error('The file has several tasks or models. Add --task, or leave out --current and --candidate');
  for (const { says, reason, serious, writer, made, ...found } of list.sort((a, b) => Number(b.serious) - Number(a.serious) || Number(b.says === 'no') - Number(a.says === 'no'))) {
    const place = { ...found, ...(current !== undefined && { current }), ...(candidate !== undefined && { candidate }) }, name = place.task + ', ' + place.current + ' to ' + place.candidate + ': ';
    if (!writer) { print(name + 'the file names no time and no writer. Nothing was sent. Export the checks again with this version.'); continue; }
    if (says === 'not yet') { print(name + 'not yet. ' + reason + ' Nothing was sent. An earlier no stays.'); continue; }
    try {
      const { status, older, saved } = await send(port, 'statement', env, { ...place, says, writer, made, ...(says === 'no' && { reason, ...(serious && { serious }) }) });
      if (saved === false) errors.push(name + 'the gateway could not save this. Free its disk and send it again');
      print(name + (older ? 'the gateway already has a newer or equal statement of ' + writer + '. This older one changes nothing. ' : says === 'no' ? 'no. ' + reason + ' The switch is stopped. ' : 'yes. This takes back an earlier no and starts nothing. ') + 'Status: ' + status);
    } catch (error) { errors.push(name + error.message); }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}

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
    ...decisions.filter(item => item.statement).map(item => item.task + ' (' + item.candidate + ') stopped by ' + item.statement.writer + ' — ' + item.statement.reason),
    ...decisions.filter(item => item.hold).map(item => item.task + ' (' + item.candidate + ') on hold — ' + item.hold),
    ...routes.map(route => `${route.task}: ${share(route.share)} on ${route.candidate} instead of ${route.current}, ${route.state}. ${route.note ?? ''}`.trim()),
    ...(routes.length ? [] : ['No switch is running. The last changes: node gateway/ctl.js log']),
    ...(lastBack && !routes.some(route => route.task === lastBack.task && route.current === lastBack.current) ? ['Last way back: ' + lastBack.task + ', ' + lastBack.at.slice(0, 10) + '. ' + lastBack.reason] : []),
    ...costs.filter(row => row.savingMicros !== undefined).map(row => `${row.task}: ${row.requests} answers from ${row.served} cost ${usd(row.costMicros)}, ` +
      (row.savingMicros === null ? 'saving not known yet' : row.savingMicros < 0 ? usd(-row.savingMicros) + ' more than ' + row.asked : usd(row.savingMicros) + ' less than ' + row.asked))],
  alerts: ({ alerts }) => alerts.map(a => `${a.at}  ${a.open ? a.level : 'resolved'}  ${a.kind}  ${a.text}`),
  scorecards: ({ scorecards }) => scorecards.map(card => `${card.task}, ${card.current} to ${card.candidate}: ${card.passed} of ${card.pairs} passed, ${card.unscored} not graded. ${card.status}`),
  log: ({ rollouts }) => rollouts.map(entry => `${entry.at}  ${entry.action} ${entry.share === undefined ? entry.says ?? entry.writer : share(entry.share)}  ${entry.task}  ${entry.override ?? entry.reason ?? (entry.action === 'statement' ? entry.writer + ' has no objection. This starts nothing.' : entry.evidence)}`)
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
    ...Object.fromEntries(['task', 'current', 'candidate', 'override', 'reason', 'split', 'file', 'checks', 'writer'].map(name => [name, { type: 'string' }])) } });
  if (values.help || !command) return print(help);
  const { help: _, json, port, file, checks, ...fields } = values;
  const change = ['promote', 'rollback', 'evidence', 'statement', 'clear'].includes(command);
  if (!change && !Object.hasOwn(views, command)) throw new Error('Unknown command. Use --help');
  if (!/^\d{1,5}$/.test(port)) throw new Error('--port must be a number');
  if (!env.INFERMIZER_ADMIN_TOKEN) throw new Error('Set the environment variable INFERMIZER_ADMIN_TOKEN');
  if (command === 'evidence' && !file) throw new Error('Give --file');
  if (command === 'statement' && !checks) throw new Error('Give --checks with a checks file');
  if (command === 'statement') return sendStatements(fs.readFileSync(checks, 'utf8'), fields, port, env, print);
  const body = change && JSON.stringify(file ? { ...JSON.parse(fs.readFileSync(file, 'utf8')), ...fields } : fields);
  const reply = await send(port, command === 'log' ? 'rollouts' : command, env, body);
  if (json) return print(JSON.stringify(reply, null, 2));
  if (!change) return print(views[command](reply).join('\n') || 'Nothing yet');
  if (command === 'clear') return print('Lifted: ' + reply.lifted.join(' ') + (reply.still.length ? ' Still standing: ' + reply.still.join(' ') + ' Add --writer to lift it.' : '') + ' Status: ' + reply.status);
  print(command === 'promote' ? `Started at ${share(reply.share)}` : command === 'rollback' ? 'Rolled back. All traffic uses the current model' : 'Saved. Status: ' + reply.status);
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { main };
