'use strict';

const neo4j = require('neo4j-driver');
const { decide } = require('../src/engine');

// The graph is a copy that can be deleted and rebuilt at any time. It holds no employee, not
// even a pseudonym. Its answers set priorities. They never count as evidence for a switch.
const labels = ['Workload', 'Task', 'Team', 'Model', 'Trait'];
const batch = 1000;

async function connectGraph({ uri, user = 'neo4j', password, database = 'neo4j' }) {
  const driver = neo4j.driver(uri, neo4j.auth.basic(user, password), { disableLosslessIntegers: true, maxConnectionPoolSize: 5 });
  try {
    await driver.verifyConnectivity({ database });
    // Model and Trait are identified by their name, the others by their Postgres ID.
    for (const label of labels) {
      await driver.executeQuery(`CREATE CONSTRAINT ${label.toLowerCase()}_id IF NOT EXISTS FOR (n:${label}) REQUIRE (n.tenantId, n.id) IS UNIQUE`, {}, { database });
    }
  } catch (error) { await driver.close(); throw error; }
  return { driver, database, close: () => driver.close() };
}

function stage(row) {
  if (row.action === 'move') return 'moved';
  if (row.action === 'keep' || row.action === 'roll back') return 'kept';
  const { status } = decide({ ...row, totalsOnly: true });
  return ['Totals only', 'More samples needed'].includes(status) ? 'testing' : 'blocked';
}

// Current state of workloads in Postgres. A workload without usage is not in the graph.
async function workloads(client, ids) {
  const { rows } = await client.query(`SELECT w.id, w.task_id AS task, w.current_model AS current, w.candidate_model AS candidate,
      (array_agg(u.team_id ORDER BY u.day DESC))[1] AS team, sum(u.cost_micros)::bigint AS cost, sum(u.candidate_cost_micros)::bigint AS "candidateCost",
      sum(u.checked)::bigint AS checked, sum(u.passed)::bigint AS passed, sum(u.critical)::bigint AS critical,
      (SELECT d.action FROM decisions d WHERE d.workload_id = w.id ORDER BY d.id DESC LIMIT 1) AS action
    FROM workloads w JOIN usage_daily u ON u.workload_id = w.id
    WHERE $1::uuid[] IS NULL OR w.id = ANY($1) GROUP BY w.tenant_id, w.id`, [ids]);
  return rows.map(row => ({ id: row.id, task: row.task, team: row.team, current: row.current, candidate: row.candidate,
    status: stage(row), cost: row.cost, checked: row.checked, passed: row.passed }));
}

async function state(client, ids) {
  const list = await workloads(client, ids);
  const tasks = await client.query('SELECT id, name, traits FROM tasks');
  const teams = await client.query('SELECT id, name FROM teams');
  const fallbacks = await client.query('SELECT model, fallback FROM model_fallbacks');
  return { workloads: list, tasks: tasks.rows, teams: teams.rows, fallbacks: fallbacks.rows };
}

// Tasks, teams and fallbacks are few, so they are written completely each time.
async function write(tx, tenant, data, removed) {
  const run = (query, values) => tx.run(query, { t: tenant, ...values });
  for (let i = 0; i < removed.length; i += batch) {
    await run('UNWIND $ids AS id MATCH (w:Workload {tenantId: $t, id: id}) DETACH DELETE w', { ids: removed.slice(i, i + batch) });
  }
  await run('MATCH (:Task {tenantId: $t})-[r:HAS_TRAIT]->() DELETE r');
  await run('MATCH (:Model {tenantId: $t})-[r:FALLS_BACK_TO]->() DELETE r');
  await run(`UNWIND $tasks AS row MERGE (task:Task {tenantId: $t, id: row.id}) SET task.name = row.name
    WITH task, row UNWIND row.traits AS name MERGE (trait:Trait {tenantId: $t, id: name}) MERGE (task)-[:HAS_TRAIT]->(trait)`, { tasks: data.tasks });
  await run('UNWIND $teams AS row MERGE (team:Team {tenantId: $t, id: row.id}) SET team.name = row.name', { teams: data.teams });
  await run(`UNWIND $rows AS row MERGE (a:Model {tenantId: $t, id: row.model}) MERGE (b:Model {tenantId: $t, id: row.fallback})
    MERGE (a)-[:FALLS_BACK_TO]->(b)`, { rows: data.fallbacks });
  for (let i = 0; i < data.workloads.length; i += batch) {
    const rows = data.workloads.slice(i, i + batch);
    await run('UNWIND $rows AS row MATCH (:Workload {tenantId: $t, id: row.id})-[r]->() DELETE r', { rows });
    await run(`UNWIND $rows AS row
      MATCH (task:Task {tenantId: $t, id: row.task}), (team:Team {tenantId: $t, id: row.team})
      MERGE (w:Workload {tenantId: $t, id: row.id})
      SET w.status = row.status, w.costMicros = toInteger(row.cost), w.checked = toInteger(row.checked), w.passed = toInteger(row.passed)
      MERGE (current:Model {tenantId: $t, id: row.current}) MERGE (candidate:Model {tenantId: $t, id: row.candidate})
      MERGE (w)-[:OF_TASK]->(task) MERGE (w)-[:IN_TEAM]->(team) MERGE (w)-[:USES]->(current) MERGE (w)-[:CANDIDATE]->(candidate)`, { rows });
  }
  await run('MATCH (n:Model|Trait {tenantId: $t}) WHERE NOT (n)--() DELETE n');
}

/**
 * Copy waiting changes to the graph, or everything when `all` is set. Postgres forgets the
 * changes only after Neo4j has saved them. A failure or a crash repeats the work, which is
 * safe because the current state is written and never a difference.
 */
function sync(store, graph, { all = false } = {}) {
  return store.inside('admin', async client => {
    // One writer per tenant. It reads the list first, so that a later change stays on it.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('graph'), hashtext($1))", [store.tenant]);
    const { rows: waiting } = await client.query('SELECT id, kind, entity FROM graph_outbox ORDER BY id');
    if (!waiting.length && !all) return { workloads: 0, removed: 0 };
    const ids = all ? null : [...new Set(waiting.filter(row => row.kind === 'workload').map(row => row.entity))];
    const data = await state(client, ids);
    const present = new Set(data.workloads.map(row => row.id)), removed = all ? [] : ids.filter(id => !present.has(id));
    const session = graph.driver.session({ database: graph.database });
    try {
      await session.executeWrite(async tx => {
        // One transaction, so readers see the old graph until the new one is complete.
        if (all) await tx.run('MATCH (n:Workload|Task|Team|Model|Trait {tenantId: $t}) DETACH DELETE n', { t: store.tenant });
        await write(tx, store.tenant, data, removed);
      });
    } finally { await session.close(); }
    await client.query('DELETE FROM graph_outbox WHERE id = ANY($1::bigint[])', [waiting.map(row => row.id)]);
    return { workloads: data.workloads.length, removed: removed.length };
  });
}

// Shared traits divided by all traits of both tasks. The same task scores 1.
const similarity = (a, b) => `CASE WHEN ${a} = ${b} THEN 1.0 ELSE
  toFloat(COUNT { (${a})-[:HAS_TRAIT]->()<-[:HAS_TRAIT]-(${b}) }) /
  (COUNT { (${a})-[:HAS_TRAIT]->() } + COUNT { (${b})-[:HAS_TRAIT]->() } - COUNT { (${a})-[:HAS_TRAIT]->()<-[:HAS_TRAIT]-(${b}) } + 0.000001) END`;

function graphQueries(store, graph) {
  const read = (query, values) => store.inside('viewer', async () => {
    const { records } = await graph.driver.executeQuery(query, { t: store.tenant, ...values }, { database: graph.database, routing: neo4j.routing.READ });
    return records.map(record => record.toObject());
  });
  return {
    /** Workloads that already moved to the same candidate, on the same or a similar task. */
    async peers(workload, least = 0.5) {
      const rows = await read(`MATCH (task:Task {tenantId: $t})<-[:OF_TASK]-(w:Workload {tenantId: $t, id: $id})-[:CANDIDATE]->(model:Model {tenantId: $t})
        MATCH (model)<-[:CANDIDATE]-(p:Workload {tenantId: $t, status: 'moved'})-[:OF_TASK]->(other:Task {tenantId: $t}), (p)-[:IN_TEAM]->(team:Team {tenantId: $t})
        WHERE p <> w
        WITH p, other, team, ${similarity('task', 'other')} AS score WHERE score >= $least
        RETURN p.id AS workload, other.name AS task, team.name AS team, p.checked AS checked, p.passed AS passed, round(score, 2) AS similarity
        ORDER BY similarity DESC, checked DESC, workload LIMIT 20`, { id: workload, least });
      // Only Postgres knows who a workload belongs to, so an erased person cannot appear here.
      return store.inside('viewer', async client => {
        const { rows: people } = await client.query('SELECT w.id, e.pseudonym FROM workloads w JOIN employees e ON e.id = w.employee_id WHERE w.id = ANY($1::uuid[])', [rows.map(row => row.workload)]);
        const names = new Map(people.map(row => [row.id, row.pseudonym]));
        return rows.filter(row => names.has(row.workload)).map(row => ({ employee: names.get(row.workload), ...row }));
      });
    },

    /** Workloads that depend on a model directly, or on a model that falls back to it. */
    affected: model => read(`MATCH path = (:Model {tenantId: $t, id: $model})<-[:FALLS_BACK_TO]-{0,5}(used:Model {tenantId: $t})
        MATCH (used)<-[link:USES|CANDIDATE]-(w:Workload {tenantId: $t})-[:OF_TASK]->(task:Task), (w)-[:IN_TEAM]->(team:Team)
        WITH w, task, team, used, type(link) AS link, min(length(path)) AS steps
        ORDER BY steps, link DESC
        WITH w, task, team, collect({model: used.id, link: link, steps: steps})[0] AS first
        RETURN w.id AS workload, task.name AS task, team.name AS team, first.model AS through,
          CASE first.link WHEN 'USES' THEN 'current' ELSE 'candidate' END AS role, first.steps AS steps, w.costMicros AS costMicros
        ORDER BY steps, costMicros DESC, workload`, { model }),

    /**
     * Where the next check helps most: one workload per task and candidate, with the number of
     * others that wait for the same kind of result. Tasks are compared, not every pair of
     * workloads, because a large team has thousands of those.
     */
    nextChecks: (least = 0.5) => read(`MATCH (task:Task {tenantId: $t})<-[:OF_TASK]-(w:Workload {tenantId: $t, status: 'testing'})-[:CANDIDATE]->(model:Model {tenantId: $t})
        WITH task, model, w ORDER BY w.checked DESC, w.id
        WITH task, model, collect(w)[0] AS first, count(w) AS waiting, sum(w.costMicros) AS cost
        WITH collect({task: task, model: model, first: first, waiting: waiting, cost: cost}) AS groups
        UNWIND groups AS a UNWIND groups AS b
        WITH a, b, a.task AS task, b.task AS other WHERE a.model = b.model
        WITH a, b, task, ${similarity('task', 'other')} AS score WHERE score >= $least
        WITH a.first AS w, task, a.model AS model, sum(b.waiting) - 1 AS informs, sum(b.cost) AS cost WHERE informs > 0
        RETURN w.id AS workload, task.name AS task, model.id AS candidate, w.checked AS checked, informs, cost - w.costMicros AS costMicros
        ORDER BY informs DESC, costMicros DESC, workload LIMIT 10`, { least })
  };
}

module.exports = { connectGraph, sync, graphQueries };
