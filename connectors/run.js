'use strict';

// Fetches usage from a vendor and writes the CSV file that the dashboard opens.
const fs = require('node:fs');
const { createHmac } = require('node:crypto');
const { parseArgs } = require('node:util');
const { header, parse } = require('../src/usage');
const { Stop } = require('./client');
const { readMap, usable, kinds } = require('./map');
const { text, usd } = require('./money');
const { open, sources, day } = require('./sources');

const help = `Usage: node connectors/run.js --source NAME --from DATE --to DATE --map FILE --out FILE

  --source   anthropic, openai or litellm
  --from     First UTC day, such as 2026-12-01
  --to       Last UTC day
  --map      JSON file with your tasks, candidate models and prices
  --out      New CSV file for the dashboard

Environment: INFERMIZER_PSEUDONYM_KEY, optionally INFERMIZER_TENANT, and one of
  ANTHROPIC_ANALYTICS_KEY, OPENAI_ADMIN_KEY, or LITELLM_KEY with LITELLM_URL
`;

const none = 'No candidate', unlabelled = 'Unlabelled';

/**
 * The same form as server/store.js: the same key and tenant give the same pseudonym for the
 * label "source:ID". The database keeps a finished pseudonym as it is.
 */
function pseudonyms(source, { INFERMIZER_PSEUDONYM_KEY: secret, INFERMIZER_TENANT: tenant = '' }) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Stop('Set INFERMIZER_PSEUDONYM_KEY to at least 32 random characters');
  return id => 'p-' + createHmac('sha256', secret).update(tenant + '\n' + source + ':' + id).digest('hex').slice(0, 16);
}

/** Combine vendor records into dashboard rows. Every missing price is reported at once. */
function combine(records, map, name) {
  const groups = new Map(), missing = new Set(), noCandidate = new Set(), noTask = new Set(), spend = new Map();
  let calculated = 0, requests = 0;

  function price(model, tokens) {
    const prices = map.prices.get(model);
    let total = 0n;
    for (const kind of kinds) {
      if (!tokens[kind]) continue;
      if (prices?.[kind] === undefined) missing.add('"' + model + '" ' + kind);
      else total += BigInt(tokens[kind]) * prices[kind];
    }
    return total;
  }

  for (const record of records) {
    const known = record.ids.find(id => map.tasks.has(id)), place = map.tasks.get(known);
    const candidate = map.candidates.get(record.model);
    const current = usable(record.model) ? record.model : record.model.replace(/[\x00-\x1f\x7f]/g, '').replace(/^[=+@\s-]+/, '').slice(0, 80).trim() || 'Unknown model';
    const own = (record.billed ?? price(record.model, record.tokens)) + record.other;
    if (record.billed === null) calculated += record.requests;
    requests += record.requests;
    if (!place) for (const id of record.ids) noTask.add(id);
    if (!candidate) noCandidate.add(current);
    // Without a task or a candidate there is nothing to recommend. Equal costs make sure of that.
    const compared = place && candidate;
    const other = compared ? price(candidate, record.tokens) + record.other : own;
    const employee = record.person !== null ? name(record.person) : place ? ('Unattributed ' + place.team).slice(0, 80).trim() : 'Unattributed';
    const task = place?.task ?? unlabelled;
    const id = JSON.stringify([record.day, employee, task, current]);
    if (!groups.has(id)) groups.set(id, { day: record.day, employee, task, current, candidate: compared ? candidate : none, requests: 0, cost: 0n, candidateCost: 0n });
    const group = groups.get(id);
    group.requests += record.requests;
    group.cost += own;
    group.candidateCost += other;
    if (place) {
      if (!spend.has(employee)) spend.set(employee, new Map());
      spend.get(employee).set(place.team, (spend.get(employee).get(place.team) ?? 0n) + own);
    }
  }
  if (missing.size) throw new Stop('Add these prices to the map file: ' + [...missing].sort().join(', '));

  // The dashboard keeps each person in one team. The team with the highest cost is used.
  let several = 0;
  const team = new Map([...spend].map(([employee, totals]) => {
    if (totals.size > 1) several++;
    return [employee, [...totals].sort((a, b) => a[1] === b[1] ? a[0].localeCompare(b[0]) : a[1] > b[1] ? -1 : 1)[0][0]];
  }));
  const all = [...groups.values()], rows = all.filter(row => row.requests > 0 && row.cost >= 0n && row.candidateCost >= 0n)
    .map(row => ({ ...row, team: team.get(row.employee) ?? 'Unassigned' }))
    .sort((a, b) => a.day.localeCompare(b.day) || a.employee.localeCompare(b.employee) || a.task.localeCompare(b.task) || a.current.localeCompare(b.current));
  return { rows, dropped: all.length - rows.length, calculated, requests, several, noCandidate: [...noCandidate].sort(), noTask: [...noTask].sort() };
}

function csv(rows) {
  const cell = value => /[",]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  // No vendor knows whether an answer was good, so the three check counts are zero.
  return [header, ...rows.map(row => [row.day, row.employee, row.team, row.task, row.current, row.candidate].map(cell)
    .concat(row.requests, text(row.cost), text(row.candidateCost), 0, 0, 0).join(','))].join('\r\n') + '\r\n';
}

function dates(from, to, now) {
  const read = value => {
    const time = /^\d{4}-\d\d-\d\d$/.test(value ?? '') ? Date.parse(value) : NaN;
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw new Stop('Give --from and --to as dates, such as 2026-12-01');
    return time;
  };
  const start = read(from), end = read(to) + day;
  if (start >= end) throw new Stop('--from is after --to');
  if (end - day > now) throw new Stop('--to is in the future');
  return { from: start, to: end };
}

const few = list => list.slice(0, 10).join(', ') + (list.length > 10 ? ' and ' + (list.length - 10) + ' more' : '');

async function main(args, { env = process.env, print = console.log, now = Date.now(), connection } = {}) {
  let options;
  try {
    options = parseArgs({ args, options: { help: { type: 'boolean' }, ...Object.fromEntries(['source', 'from', 'to', 'map', 'out'].map(name => [name, { type: 'string' }])) } }).values;
  } catch { throw new Stop('Unknown option. Use --help'); }
  if (options.help || !args.length) return print(help);
  if (!Object.hasOwn(sources, options.source ?? '')) throw new Stop('--source needs anthropic, openai or litellm');
  if (!options.map || !options.out) throw new Stop('Give --map and --out');
  const range = dates(options.from, options.to, now);
  let map;
  try { map = JSON.parse(fs.readFileSync(options.map, 'utf8')); } catch { throw new Stop('The map file is missing or is not JSON'); }
  map = readMap(map);
  const name = pseudonyms(options.source, env), read = open(options.source, env, connection);
  if (fs.existsSync(options.out)) throw new Stop('The output file exists already. Choose another name');

  const { records, notes, unmatched } = await read(range);
  const result = combine(records, map, name);
  if (!result.rows.length) throw new Stop(['No usage was found in these days, so no file was written', ...notes].join('. '));
  const output = csv(result.rows);
  // The dashboard's own reader has the last word, so a file that it refuses is never written.
  try { parse(output); } catch (error) { throw new Stop('The result does not fit the dashboard: ' + error.message + '. Try fewer days'); }
  fs.writeFileSync(options.out, output, { flag: 'wx', mode: 0o600 });

  const total = result.rows.reduce((sum, row) => sum + row.cost, 0n), show = value => '$' + (Number(value * 100n / usd) / 100).toFixed(2);
  const hidden = result.rows.filter(row => row.task === unlabelled).reduce((sum, row) => sum + row.cost, 0n);
  print(result.rows.length + ' rows, ' + new Set(result.rows.map(row => row.employee)).size + ' people, ' + result.requests + ' requests, ' + show(total));
  if (range.to > now) notes.push('The last day is not over yet');
  if (result.calculated) notes.push('The current cost of ' + result.calculated + ' requests is calculated from your prices, because the vendor gives no exact charge');
  if (hidden) notes.push(show(hidden) + ' has no task. Add these IDs to the map file: ' + (few(result.noTask) || 'the vendor gives none for this usage'));
  if (result.noCandidate.length) notes.push('No candidate is set for: ' + few(result.noCandidate));
  if (unmatched !== 0n) notes.push((unmatched < 0n ? '-' + show(-unmatched) : show(unmatched)) + ' of the bill does not belong to one person\'s model use and is left out or calculated instead');
  if (result.several) notes.push(result.several + ' people work for several teams. Each is shown in the team with the highest cost');
  if (result.dropped) notes.push(result.dropped + ' rows without requests or with a negative cost are left out');
  notes.push('The candidate cost is an estimate from the same token counts. A switch still needs quality checks');
  for (const note of notes) print('- ' + note + '.');
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Stop ? error.message : 'Unexpected error: ' + (error.code ?? error.name));
  process.exitCode = 1;
});
module.exports = { main, combine, csv, pseudonyms };
