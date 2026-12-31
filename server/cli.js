'use strict';

const fs = require('node:fs');
const { parseArgs } = require('node:util');
const { migrate, createTenant, setMember, inviteMember } = require('./migrate');
const { siteAddress } = require('./web');
const { connect } = require('./database');
const { store } = require('./store');
const { readGateway, gatewayResults } = require('./gateway');
const { connectGraph, sync, graphQueries } = require('./graph');

const help = `Usage: node server/cli.js COMMAND [options]

Setup, with DATABASE_ADMIN_URL and DATABASE_URL:
  migrate                                   Create or update the tables
  tenant --name NAME --owner USER           Create a tenant and print its ID
  member --user USER --role ROLE            Add a member (owner, admin or viewer)
  invite --user USER                        Print a private link. Signs out the devices of this member

Daily work, with DATABASE_URL:
  import FILE [--replace-critical]          Import a usage CSV. The option allows it to remove critical failures
  recommendations [--days N]                Show the dashboard's results
  decide WORKLOAD ACTION [--reason TEXT]    Record keep, test, move or "roll back"
                                            A move needs --reason. Team storage holds daily totals only.
  erase PERSON                              Delete one person's data
  retain --days N                           Delete older usage and gateway counts

Gateway results, with DATABASE_URL:
  gateway FOLDER [--source NAME]            Save the log, costs and checks from a gateway's data folder
  switches [--days N]                       Show switches and rollbacks, newest first
  savings [--days N]                        Show what each switch cost and saved

Graph, with NEO4J_URI and NEO4J_PASSWORD as well:
  graph sync                                Copy waiting changes
  graph rebuild                             Delete this tenant's graph and copy everything
  graph traits TASK TRAIT,TRAIT             Describe what a task needs
  graph fallback MODEL [OTHER]              State which model replaces it, or clear that
  graph peers WORKLOAD                      Who already moved a similar task to this candidate
  graph affected MODEL                      What depends on a model
  graph next                                Which check helps most other workloads

Set INFERMIZER_TENANT and INFERMIZER_USER, or use --tenant and --as.
Add --json for machine-readable output.
`;

function setting(name) {
  if (!process.env[name]) throw new Error('Set the environment variable ' + name);
  return process.env[name];
}

const usd = micros => '$' + (micros / 1e6).toFixed(2);

async function main(args) {
  const { values: options, positionals: [command, ...rest] } = parseArgs({ args, allowPositionals: true, options: {
    help: { type: 'boolean' }, json: { type: 'boolean' }, 'replace-critical': { type: 'boolean' }, ...Object.fromEntries(['tenant', 'as', 'name', 'owner', 'user', 'role', 'days', 'reason', 'source'].map(name => [name, { type: 'string' }])) } });
  if (options.help || !command) return void process.stdout.write(help);
  const show = (value, text) => console.log(options.json ? JSON.stringify(value, null, 2) : text);
  const days = options.days === undefined ? undefined : Number(options.days);
  if (days !== undefined && !(Number.isInteger(days) && days > 0)) throw new Error('--days needs a whole number');

  if (command === 'migrate') {
    const applied = await migrate(setting('DATABASE_ADMIN_URL'), setting('DATABASE_URL'));
    return show(applied, applied.length ? 'Applied ' + applied.join(', ') : 'Already up to date');
  }
  if (command === 'tenant') {
    if (!options.name || !options.owner) throw new Error('Give --name and --owner');
    const id = await createTenant(setting('DATABASE_ADMIN_URL'), options.name, options.owner);
    return show({ id }, id);
  }
  const tenant = options.tenant ?? setting('INFERMIZER_TENANT');
  if (command === 'member') {
    if (!options.user || !options.role) throw new Error('Give --user and --role');
    await setMember(setting('DATABASE_ADMIN_URL'), tenant, options.user, options.role);
    return show({ user: options.user, role: options.role }, options.user + ' is now ' + options.role);
  }

  if (command === 'invite') {
    if (!options.user) throw new Error('Give --user');
    const origin = siteAddress(setting('INFERMIZER_WEB_ORIGIN')), link = origin + '/join.html#' + await inviteMember(setting('DATABASE_ADMIN_URL'), tenant, options.user);
    return show({ link }, link + '\nThe link works once, for 48 hours.');
  }

  const database = await connect(setting('DATABASE_URL'));
  let graph;
  try {
    const team = store(database, { tenant, actor: options.as ?? setting('INFERMIZER_USER'), key: process.env.INFERMIZER_PSEUDONYM_KEY });
    const openGraph = async () => {
      setting('NEO4J_URI');
      try {
        return graph = await connectGraph({ uri: process.env.NEO4J_URI, user: process.env.NEO4J_USERNAME, password: setting('NEO4J_PASSWORD'), database: process.env.NEO4J_DATABASE });
      } catch (error) { throw new Error('Neo4j is not available: ' + (error.code ?? error.message)); }
    };
    // The graph is optional. If it fails, the change is safe in Postgres and waits in the outbox.
    const follow = async () => {
      if (!process.env.NEO4J_URI) return;
      try { await sync(team, await openGraph()); }
      catch (error) { console.error('The graph is not updated yet. Run "graph sync" later. ' + error.message); process.exitCode = 3; }
    };

    if (command === 'import') {
      const result = await team.importCSV(fs.readFileSync(rest[0] ?? '', 'utf8'), { replaceCritical: options['replace-critical'] });
      show(result, result.rows + ' rows read, ' + result.changed + ' changed' + (result.skipped ? ', ' + result.skipped + ' skipped for erased people' : '')
        + (result.checksKept ? '. ' + result.checksKept + ' rows had no checks, so the stored checks stay' : ''));
      return await follow();
    }
    if (command === 'recommendations') {
      const result = await team.recommendations({ days });
      return show(result, 'Daily totals cannot approve a move. Give --reason for a move. Spend ' + usd(result.cost) + ' until ' + result.end + '\n' + result.workloads.map(item =>
        [item.id, item.status, usd(item.savings), item.task, item.employee, item.current + ' to ' + item.candidate].join('  ')).join('\n'));
    }
    if (command === 'decide') {
      const result = await team.decide(rest[0], rest[1], { reason: options.reason });
      show(result, 'Recorded: ' + result.action + ' (' + result.evidence.status + (result.override ? ', overridden' : '') + ')');
      return await follow();
    }
    if (command === 'erase') {
      const result = await team.erase(rest[0] ?? '');
      show(result, (result.found ? 'Erased ' + result.workloads + ' workloads' : 'No stored data') + ' for ' + result.pseudonym + '. Later imports skip this person.');
      return await follow();
    }
    if (command === 'retain') {
      const result = await team.retain(days);
      show(result, result.rows + ' rows, ' + result.people + ' people and ' + result.gateway + ' days of gateway counts deleted'
        + (result.critical ? '. ' + result.critical + ' critical failures are gone with them, so check those models again before a move' : ''));
      return await follow();
    }
    const results = gatewayResults(team);
    if (command === 'gateway') {
      const { damaged, ...files } = readGateway(rest[0] ?? 'local-data/gateway'), result = await results.save(files, options.source);
      return show({ ...result, damaged }, result.events + ' log entries, ' + result.costs + ' days of costs and ' + result.checks + ' days of checks are new or changed' + (damaged ? '. ' + damaged + ' damaged log lines were left out' : ''));
    }
    if (command === 'switches') {
      const rows = await results.switches(days);
      return show(rows, rows.map(row => [row.at.toISOString().slice(0, 16).replace('T', ' '), row.action + ' ' + Math.round(row.share * 100) + '%', row.task, row.current + ' to ' + row.candidate,
        row.automatic ? 'automatic' : row.override ? 'by a person, without enough evidence' : 'by a person', row.reason ?? row.evidence ?? ''].join('  ')).join('\n') || 'Nothing yet');
    }
    if (command === 'savings') {
      const rows = await results.savings(days), known = rows.filter(row => row.savingMicros !== null);
      return show(rows, rows.length ? 'Saved about ' + usd(known.reduce((sum, row) => sum + row.savingMicros, 0)) + (known.length < rows.length ? ', without ' + (rows.length - known.length) + ' that cannot be calculated yet' : '') + '\n' + rows.map(row =>
        [row.task, row.asked + ' to ' + row.served, row.requests + ' requests', 'cost ' + usd(row.costMicros), row.savingMicros === null ? 'saving not known yet' : 'saved about ' + usd(row.savingMicros), row.from + ' to ' + row.to].join('  ')).join('\n') : 'Nothing yet');
    }
    if (command !== 'graph') throw new Error('Unknown command. Use --help');
    const [action, first, second] = rest;
    if (action === 'traits') { show(await team.setTraits(first, (second ?? '').split(',').filter(Boolean)), 'Saved'); return await follow(); }
    if (action === 'fallback') { await team.setFallback(first, second); show({}, 'Saved'); return await follow(); }
    await openGraph();
    if (action === 'sync' || action === 'rebuild') {
      const result = await sync(team, graph, { all: action === 'rebuild' });
      return show(result, result.workloads + ' workloads written, ' + result.removed + ' removed');
    }
    const queries = graphQueries(team, graph);
    const answers = { peers: () => queries.peers(first), affected: () => queries.affected(first), next: () => queries.nextChecks() };
    if (!Object.hasOwn(answers, action ?? '')) throw new Error('Unknown graph command. Use --help');
    const rows = await answers[action]();
    show(rows, rows.length ? rows.map(row => Object.entries(row).map(([name, value]) => name + ' ' + value).join(', ')).join('\n') : 'Nothing found');
  } finally {
    await graph?.close();
    await database.close();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // Database messages can repeat stored values, so only their code is shown.
  console.error(error.severity ? 'Database error ' + error.code : error.message || error.code);
  process.exitCode = 1;
});
