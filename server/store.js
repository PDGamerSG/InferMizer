'use strict';

const { createHash, createHmac } = require('node:crypto');
const { parse } = require('../src/usage');
const { analyze, decide: assess, notices, policy } = require('../src/engine');
const { uuid } = require('./database');

const levels = ['viewer', 'admin', 'owner'];

/**
 * All team data for one tenant. `actor` must be a member. Viewers can only read. `key` turns
 * employee labels into pseudonyms and never enters the database.
 */
function store(database, { tenant, actor, key }) {
  const inside = (level, work) => database.withTenant(tenant, async client => {
    const { rows: [member] } = await client.query('SELECT role FROM members WHERE user_id = $1', [actor]);
    if (!member || levels.indexOf(member.role) < levels.indexOf(level)) throw new Error('This member may not do that');
    return work(client);
  });
  const audit = (client, action, detail = {}, subject = null) =>
    client.query('INSERT INTO audit_log (tenant_id, actor, action, subject, detail) VALUES ($1, $2, $3, $4, $5)', [tenant, actor, action, subject, detail]);
  const queue = (client, ids) => client.query(
    "INSERT INTO graph_outbox (tenant_id, kind, entity) SELECT $1, 'workload', id FROM unnest($2::uuid[]) AS id", [tenant, ids]);
  // Imports and erasures of one tenant wait for each other, so an erased person cannot slip back in.
  const lock = client => client.query("SELECT pg_advisory_xact_lock(hashtext('import'), hashtext($1))", [tenant]);

  function pseudonym(label) {
    if (/^p-[0-9a-f]{16}$/.test(label)) return label;
    if (typeof key !== 'string' || key.length < 32) throw new Error('Set INFERMIZER_PSEUDONYM_KEY to at least 32 random characters');
    return 'p-' + createHmac('sha256', key).update(tenant + '\n' + label).digest('hex').slice(0, 16);
  }

  /**
   * Values in the file replace stored values for the same day, person, task and current model.
   * A row without checks keeps the stored checks, and a critical failure disappears only with `replaceCritical`.
   */
  const importCSV = (text, { replaceCritical = false } = {}) => inside('admin', async client => {
    const records = parse(text).map(row => ({ ...row, employee: pseudonym(row.employee) }));
    if (records.some(row => row.version)) throw new Error('Team storage cannot keep candidate versions. Open this file in the workspace instead');
    if (records.some(row => row.compared)) throw new Error('These checks come from a comparison of several models. The team storage cannot keep that number yet, so the evidence would look stronger than it is. Open the file in the workspace instead');
    const hash = createHash('sha256').update(text).digest('hex');
    await lock(client);
    const { rows: [last] } = await client.query('SELECT file_hash FROM imports ORDER BY id DESC LIMIT 1');
    const { rows: gone } = await client.query('SELECT pseudonym FROM erasures');
    const erased = new Set(gone.map(row => row.pseudonym));
    const kept = records.filter(row => !erased.has(row.employee)), skipped = records.length - kept.length;
    if (last?.file_hash === hash) return { rows: kept.length, changed: 0, skipped, checksKept: 0, repeated: true };

    // IDs are matched here and not with joins: the database has no statistics on new rows yet, and plans such joins badly.
    async function resolve(table, column, field) {
      await client.query(`INSERT INTO ${table} (tenant_id, ${column}) SELECT $1, value FROM unnest($2::text[]) AS value ON CONFLICT DO NOTHING`,
        [tenant, [...new Set(kept.map(row => row[field]))]]);
      const { rows } = await client.query(`SELECT id, ${column} AS name FROM ${table}`);
      return new Map(rows.map(row => [row.name, row.id]));
    }
    const teams = await resolve('teams', 'name', 'team'), tasks = await resolve('tasks', 'name', 'task'), people = await resolve('employees', 'pseudonym', 'employee');
    const place = row => [people.get(row.employee), tasks.get(row.task), row.current].join('\n');
    const pairs = [...new Map(kept.map(row => [place(row) + '\n' + row.candidate, row])).values()];
    await client.query(`INSERT INTO workloads (tenant_id, employee_id, task_id, current_model, candidate_model)
      SELECT $1, * FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[]) ON CONFLICT DO NOTHING`,
      [tenant, pairs.map(row => people.get(row.employee)), pairs.map(row => tasks.get(row.task)), pairs.map(row => row.current), pairs.map(row => row.candidate)]);
    const known = new Map(); // For each person, task and current model: candidate to workload ID.
    for (const { id, person, task, current, candidate } of (await client.query(
      'SELECT id, employee_id AS person, task_id AS task, current_model AS current, candidate_model AS candidate FROM workloads')).rows) {
      const where = [person, task, current].join('\n');
      if (!known.has(where)) known.set(where, new Map());
      known.get(where).set(candidate, id);
    }

    // Usage often comes again without checks. That must not turn a rejected model into an untested one.
    const same = kept.flatMap(row => [...known.get(place(row))].map(([candidate, id]) => ({ row, id, same: candidate === row.candidate })));
    const { rows: stored } = await client.query(`SELECT o.at, u.checked, u.passed, u.critical FROM usage_daily u
      JOIN unnest($1::uuid[], $2::date[]) WITH ORDINALITY AS o(id, day, at) ON o.id = u.workload_id AND o.day = u.day WHERE u.checked > 0`,
      [same.map(item => item.id), same.map(item => item.row.date)]);
    let checksKept = 0;
    const lost = new Set();
    for (const { at, ...checks } of stored) {
      const { row, same: updated } = same[at - 1];
      if (updated && !row.checked) {
        if (row.requests < checks.checked) throw new Error(row.date + ', ' + row.task + ': the file has fewer requests than the stored checks. Import the checks for this day too');
        Object.assign(row, checks);
        checksKept++;
      } else if (updated ? row.critical < checks.critical : checks.critical) lost.add(row.date + ' ' + row.task);
    }
    if (lost.size && !replaceCritical) throw new Error('This file would remove stored critical failures: ' + [...lost].slice(0, 3).join(', ') + (lost.size > 3 ? ' and ' + (lost.size - 3) + ' more' : '')
      + '. If they were wrong, import the file on the command line with --replace-critical');

    // A new candidate for the same day replaces the old one. Keeping both would count the same requests twice.
    const others = kept.flatMap(row => [...known.get(place(row))].filter(([candidate]) => candidate !== row.candidate).map(([, id]) => ({ id, day: row.date })));
    const { rows: replaced } = others.length ? await client.query(`DELETE FROM usage_daily u USING unnest($1::uuid[], $2::date[]) AS o(id, day)
      WHERE u.workload_id = o.id AND u.day = o.day RETURNING u.workload_id AS id`, [others.map(row => row.id), others.map(row => row.day)]) : { rows: [] };
    const column = pick => kept.map(pick);
    const { rows: written } = await client.query(`INSERT INTO usage_daily AS u
        (tenant_id, workload_id, day, team_id, requests, cost_micros, candidate_cost_micros, checked, passed, critical)
      SELECT $1, * FROM unnest($2::uuid[], $3::date[], $4::uuid[], $5::bigint[], $6::bigint[], $7::bigint[], $8::bigint[], $9::bigint[], $10::bigint[])
      ON CONFLICT (tenant_id, workload_id, day) DO UPDATE SET team_id = EXCLUDED.team_id, requests = EXCLUDED.requests,
        cost_micros = EXCLUDED.cost_micros, candidate_cost_micros = EXCLUDED.candidate_cost_micros,
        checked = EXCLUDED.checked, passed = EXCLUDED.passed, critical = EXCLUDED.critical
      WHERE (u.team_id, u.requests, u.cost_micros, u.candidate_cost_micros, u.checked, u.passed, u.critical) IS DISTINCT FROM
        (EXCLUDED.team_id, EXCLUDED.requests, EXCLUDED.cost_micros, EXCLUDED.candidate_cost_micros, EXCLUDED.checked, EXCLUDED.passed, EXCLUDED.critical)
      RETURNING u.workload_id AS id`, [tenant, column(row => known.get(place(row)).get(row.candidate)), column(row => row.date), column(row => teams.get(row.team)),
      ...['requests', 'cost', 'candidateCost', 'checked', 'passed', 'critical'].map(field => column(row => row[field]))]);
    const changed = written.length;
    await queue(client, [...new Set([...replaced, ...written].map(row => row.id))]);
    await client.query('INSERT INTO imports (tenant_id, file_hash, rows, changed, actor) VALUES ($1, $2, $3, $4, $5)', [tenant, hash, kept.length, changed, actor]);
    await audit(client, 'import', { file: hash, rows: kept.length, changed, skipped, ...(lost.size && { criticalReplaced: lost.size }) });
    return { rows: kept.length, changed, skipped, checksKept, repeated: false };
  });

  // The same record shape as the CSV importer gives the dashboard.
  async function usage(client, workload = null) {
    const { rows } = await client.query(`SELECT w.id AS workload, u.day::text AS date, e.pseudonym AS employee, m.name AS team, t.name AS task,
        w.current_model AS current, w.candidate_model AS candidate, u.requests, u.cost_micros AS cost, u.candidate_cost_micros AS "candidateCost",
        u.checked, u.passed, u.critical
      FROM usage_daily u JOIN workloads w ON w.id = u.workload_id JOIN employees e ON e.id = w.employee_id
        JOIN tasks t ON t.id = w.task_id JOIN teams m ON m.id = u.team_id
      WHERE $1::uuid IS NULL OR w.id = $1 ORDER BY u.day, e.pseudonym, t.name, w.current_model`, [workload]);
    return rows;
  }

  /** All stored usage in the form of the dashboard's records, for the workspace page. */
  const records = () => inside('viewer', async client => (await usage(client)).map(({ workload, ...row }) => row));

  /** The dashboard's own calculation, with the stored ID of each workload added. */
  const recommendations = (options = {}) => inside('viewer', async client => {
    const rows = await usage(client);
    const ids = new Map(rows.map(row => [JSON.stringify([row.employee, row.team, row.task, row.current, row.candidate]), row.workload]));
    const result = analyze(rows, options);
    const { rows: latest } = await client.query(`SELECT DISTINCT ON (workload_id) workload_id AS id, action, override_reason AS reason, actor, created_at AS at
      FROM decisions ORDER BY workload_id, id DESC`);
    const decided = new Map(latest.map(({ id, ...decision }) => [id, decision]));
    for (const item of result.workloads) {
      item.id = ids.get(item.key);
      item.decision = decided.get(item.id) ?? null;
    }
    return result;
  });

  /** Record a decision with a copy of its evidence. Daily totals always need a reason for a move. */
  const decide = (workload, action, { reason, limits = policy } = {}) => inside('admin', async client => {
    if (!uuid.test(workload)) throw new Error('Invalid workload ID');
    const rows = await usage(client, workload);
    if (!rows.length) throw new Error('Workload not found');
    const total = { requests: 0, cost: 0, candidateCost: 0, checked: 0, passed: 0, critical: 0 };
    for (const row of rows) for (const field of Object.keys(total)) total[field] += row[field];
    // Other candidates for the same person, task and model give more chances of a wrong approval.
    const { rows: tested } = await client.query(`SELECT o.id AS candidate, min(u.day)::text AS since FROM workloads w
      JOIN workloads o ON o.employee_id = w.employee_id AND o.task_id = w.task_id AND o.current_model = w.current_model
      JOIN usage_daily u ON u.workload_id = o.id AND u.checked > 0 WHERE w.id = $1 GROUP BY o.id`, [workload]);
    // A critical failure of anyone with this task and pair of models blocks it for everyone, as in the list.
    const { rows: [others] } = await client.query(`SELECT coalesce(sum(u.critical), 0)::int AS critical FROM workloads w
      JOIN workloads o ON o.task_id = w.task_id AND o.current_model = w.current_model AND o.candidate_model = w.candidate_model AND o.id <> w.id
      JOIN usage_daily u ON u.workload_id = o.id WHERE w.id = $1`, [workload]);
    const { compared, bound, status } = assess({ ...total, totalsOnly: true, otherCritical: others.critical, tested, candidate: workload, checkDays: rows,
      ending: notices(rows[0].current, rows[0].candidate) }, limits);
    const evidence = { ...total, ...(compared > 1 && { compared }), from: rows[0].date, to: rows.at(-1).date, bound, status,
      policy: { minimum: limits.minimum, threshold: limits.threshold } };
    const override = action === 'move';
    if (override && !reason?.trim()) throw new Error('Not enough evidence for a move: ' + evidence.status.toLowerCase() + '. Team storage has daily totals only. Give a reason to override with --reason');
    await client.query('INSERT INTO decisions (tenant_id, workload_id, action, evidence, override_reason, actor) VALUES ($1, $2, $3, $4, $5, $6)',
      [tenant, workload, action, evidence, override ? reason.trim() : null, actor]);
    await queue(client, [workload]);
    // The reason stays with the decision, because free text can name a person and must be erasable.
    await audit(client, 'decide', { action, status: evidence.status, override }, workload);
    return { action, evidence, override };
  });

  /** Delete one person's rows. The pseudonym stays on a block list, so old files cannot restore them. */
  const erase = label => inside('admin', async client => {
    const name = pseudonym(label);
    await lock(client);
    const { rows } = await client.query('SELECT w.id FROM workloads w JOIN employees e ON e.id = w.employee_id WHERE e.pseudonym = $1', [name]);
    await queue(client, rows.map(row => row.id));
    const { rowCount } = await client.query('DELETE FROM employees WHERE pseudonym = $1', [name]);
    await client.query('INSERT INTO erasures (tenant_id, pseudonym) VALUES ($1, $2) ON CONFLICT DO NOTHING', [tenant, name]);
    await audit(client, 'erase person', { workloads: rows.length });
    return { pseudonym: name, found: rowCount === 1, workloads: rows.length };
  });

  /** Delete usage older than `days` before today, and people with no usage left. */
  const retain = days => inside('admin', async client => {
    if (!Number.isInteger(days) || days < 1) throw new Error('Keep at least 1 day');
    await lock(client);
    const { rows } = await client.query("DELETE FROM usage_daily WHERE day <= (now() AT TIME ZONE 'UTC')::date - $1::int RETURNING workload_id AS id, critical", [days]);
    const critical = rows.reduce((sum, row) => sum + row.critical, 0);
    let gateway = 0;
    for (const table of ['gateway_costs', 'gateway_checks']) gateway += (await client.query(`DELETE FROM ${table} WHERE day <= (now() AT TIME ZONE 'UTC')::date - $1::int`, [days])).rowCount;
    const { rows: idle } = await client.query(`SELECT w.id FROM workloads w WHERE NOT EXISTS
      (SELECT FROM usage_daily u JOIN workloads o ON o.id = u.workload_id WHERE o.employee_id = w.employee_id)`);
    await queue(client, [...new Set([...rows, ...idle].map(row => row.id))]);
    const { rowCount: people } = await client.query(`DELETE FROM employees e WHERE NOT EXISTS
      (SELECT FROM usage_daily u JOIN workloads w ON w.id = u.workload_id WHERE w.employee_id = e.id)`);
    await audit(client, 'apply retention', { days, rows: rows.length, people, gateway, critical });
    return { rows: rows.length, people, gateway, critical };
  });

  /** Describe what a task needs. Only the graph uses this, to find similar tasks. */
  const setTraits = (task, traits) => inside('admin', async client => {
    const list = [...new Set(traits.map(trait => trait.trim().toLowerCase()))].sort();
    if (list.length > 20 || list.some(trait => !trait || trait.length > 40)) throw new Error('Use up to 20 traits of 1 to 40 characters');
    const { rows: [row] } = await client.query('UPDATE tasks SET traits = $2 WHERE name = $1 RETURNING id', [task, list]);
    if (!row) throw new Error('Task not found');
    await client.query("INSERT INTO graph_outbox (tenant_id, kind, entity) VALUES ($1, 'task', $2)", [tenant, row.id]);
    await audit(client, 'set traits', { traits: list }, row.id);
    return list;
  });

  /** State that requests move to `fallback` when `model` is unavailable. An empty value clears it. */
  const setFallback = (model, fallback) => inside('admin', async client => {
    await client.query('DELETE FROM model_fallbacks WHERE model = $1', [model]);
    if (fallback) await client.query('INSERT INTO model_fallbacks (tenant_id, model, fallback) VALUES ($1, $2, $3)', [tenant, model, fallback]);
    await client.query("INSERT INTO graph_outbox (tenant_id, kind) VALUES ($1, 'fallbacks')", [tenant]);
    await audit(client, 'set fallback', { model, fallback: fallback || null });
  });

  return { tenant, inside, audit, importCSV, records, recommendations, decide, erase, retain, setTraits, setFallback };
}

module.exports = { store };
