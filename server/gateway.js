'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { saving } = require('../gateway/costs');

const hash = text => createHash('sha256').update(text).digest('hex');
const versions = targets => String(targets).split('\n').map(target => hash(target).slice(0, 16));

/** Read the files of a gateway. They can be read while it runs, because it replaces each file as a whole. */
function readGateway(folder) {
  const read = name => { try { return fs.readFileSync(path.join(folder, name), 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
  const list = name => {
    const text = read(name);
    let value;
    try { value = text === null ? [] : JSON.parse(text); } catch { throw new Error(name + ' is damaged'); }
    if (!Array.isArray(value)) throw new Error(name + ' has an unknown form');
    return value;
  };
  const log = read('rollouts.jsonl'), costs = list('costs.json'), checks = list('scorecards.json');
  if (log === null && !costs.length && !checks.length) throw new Error('No gateway results in ' + folder);
  // The last line can be half written. It arrives with the next run.
  const lines = (log ?? '').split('\n').slice(0, -1).filter(Boolean);
  const events = lines.flatMap(line => { try { return [{ ...JSON.parse(line), hash: hash(line) }]; } catch { return []; } });
  const actions = ['promote', 'advance', 'complete', 'roll back', 'refuse', 'clear', 'critical'];
  return { events: events.filter(entry => actions.includes(entry.action)), costs, checks, damaged: lines.length - events.length };
}

/**
 * Results of a gateway in the team storage. `source` tells several gateways apart. Sending the
 * same files again changes nothing.
 */
function gatewayResults(team) {
  const cut = (value, most) => value === undefined || value === null ? null : String(value).slice(0, most);

  const save = ({ events, costs, checks }, source = 'gateway') => team.inside('admin', async client => {
    if (typeof source !== 'string' || !source.trim() || source.length > 80) throw new Error('A gateway needs a name of 1 to 80 characters');
    const { tenant } = team;
    const names = [...new Set([...events, ...costs, ...checks].map(item => item.task))];
    if (names.some(name => typeof name !== 'string' || !name || name.length > 80)) throw new Error('A task name has an unknown form');
    await client.query('INSERT INTO tasks (tenant_id, name) SELECT $1, value FROM unnest($2::text[]) AS value ON CONFLICT DO NOTHING', [tenant, names]);
    const tasks = new Map((await client.query('SELECT id, name FROM tasks')).rows.map(row => [row.name, row.id]));
    const table = (rows, ...fields) => fields.map(field => rows.map(field));

    const { rowCount: added } = await client.query(`INSERT INTO gateway_events
        (tenant_id, source, entry_hash, at, action, task_id, current_model, candidate_model, share, automatic, override, evidence, reason)
      SELECT $1, $2, * FROM unnest($3::text[], $4::timestamptz[], $5::text[], $6::uuid[], $7::text[], $8::text[], $9::real[], $10::boolean[], $11::boolean[], $12::text[], $13::text[])
      ON CONFLICT (tenant_id, source, entry_hash) DO NOTHING`, [tenant, source, ...table(events, e => e.hash, e => e.at, e => e.action, e => tasks.get(e.task), e => e.current, e => e.candidate,
      e => e.share, e => e.by !== 'operator', e => Boolean(e.override), e => cut(e.evidence, 80), e => cut(e.override ?? e.reason, 500))]);

    // Counts of a day only grow. A smaller count means that the gateway lost its files, so the stored one stays.
    const days = rows => rows.flatMap(row => { const [first, second] = versions(row.targets); return Object.entries(row.days).map(([day, counts]) => ({ ...row, ...counts, day, first, second })); });
    const spent = days(costs), found = days(checks);
    const { rowCount: costRows } = await client.query(`INSERT INTO gateway_costs AS c
        (tenant_id, source, task_id, asked_model, served_model, asked_version, served_version, day, requests, priced, cost_micros)
      SELECT $1, $2, * FROM unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::date[], $9::bigint[], $10::bigint[], $11::bigint[])
      ON CONFLICT (tenant_id, source, task_id, asked_model, served_model, asked_version, served_version, day) DO UPDATE
        SET requests = EXCLUDED.requests, priced = EXCLUDED.priced, cost_micros = EXCLUDED.cost_micros WHERE EXCLUDED.requests > c.requests`,
      [tenant, source, ...table(spent, r => tasks.get(r.task), r => r.asked, r => r.served, r => r.first, r => r.second, r => r.day, r => r.requests, r => r.priced, r => r.costMicros)]);
    const { rowCount: checkRows } = await client.query(`INSERT INTO gateway_checks AS c
        (tenant_id, source, task_id, current_model, candidate_model, current_version, candidate_version, day, pairs, passed, failed, unscored)
      SELECT $1, $2, * FROM unnest($3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::date[], $9::bigint[], $10::bigint[], $11::bigint[], $12::bigint[])
      ON CONFLICT (tenant_id, source, task_id, current_model, candidate_model, current_version, candidate_version, day) DO UPDATE
        SET pairs = EXCLUDED.pairs, passed = EXCLUDED.passed, failed = EXCLUDED.failed, unscored = EXCLUDED.unscored WHERE EXCLUDED.pairs > c.pairs`,
      [tenant, source, ...table(found, r => tasks.get(r.task), r => r.current, r => r.candidate, r => r.first, r => r.second, r => r.day, r => r.pairs, r => r.passed, r => r.failed, r => r.unscored)]);
    if (added || costRows || checkRows) await team.audit(client, 'save gateway results', { source, events: added, costs: costRows, checks: checkRows });
    return { events: added, costs: costRows, checks: checkRows };
  });

  const period = days => {
    if (days !== undefined && !(Number.isInteger(days) && days > 0)) throw new Error('Give a whole number of days');
    return days ?? null;
  };
  const recent = "($1::int IS NULL OR day > (now() AT TIME ZONE 'UTC')::date - $1::int)";

  /** Measured cost and estimated saving of each switch, with the gateway's own calculation. */
  const savings = days => team.inside('viewer', async client => {
    const { rows } = await client.query(`SELECT source, t.name AS task, asked_model AS asked, served_model AS served, asked_version, served_version,
        sum(requests)::bigint AS requests, sum(priced)::bigint AS priced, sum(cost_micros)::bigint AS "costMicros", min(day)::text AS "from", max(day)::text AS "to"
      FROM gateway_costs c JOIN tasks t ON t.id = c.task_id WHERE ${recent}
      GROUP BY source, t.name, asked_model, served_model, asked_version, served_version ORDER BY t.name, asked_model, served_model, max(day)`, [period(days)]);
    return rows.filter(row => row.served !== row.asked).map(({ asked_version: asked, served_version: _, ...row }) => {
      const old = rows.find(item => item.source === row.source && item.task === row.task && item.asked === row.asked && item.served === row.asked && item.served_version === asked);
      return { ...row, savingMicros: saving(row, old) };
    });
  });

  const switches = days => team.inside('viewer', async client => (await client.query(`SELECT e.at, e.source, t.name AS task, e.action, e.share, e.current_model AS current,
      e.candidate_model AS candidate, e.automatic, e.override, e.evidence, e.reason
    FROM gateway_events e JOIN tasks t ON t.id = e.task_id WHERE $1::int IS NULL OR e.at > now() - make_interval(days => $1::int) ORDER BY e.at DESC, e.id DESC LIMIT 200`, [period(days)])).rows);

  return { save, savings, switches };
}

module.exports = { readGateway, gatewayResults };
