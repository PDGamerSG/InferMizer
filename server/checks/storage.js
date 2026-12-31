'use strict';

// Runs against real databases in throwaway Docker containers. Start it with "npm test" in server/.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { missing, start, until, stop } = require('./support');
const { migrate, createTenant, setMember } = require('../migrate');
const { connect } = require('../database');
const { store } = require('../store');
const { readGateway, gatewayResults } = require('../gateway');
const { createGateway } = require('../../gateway');
const { configure } = require('../../gateway/config');
const { mockProvider } = require('../../gateway/mock');
const { connectGraph, sync, graphQueries } = require('../graph');
const { header, parse, demoCSV } = require('../../src/usage');
const { analyze } = require('../../src/engine');

const password = randomBytes(16).toString('hex'), key = randomBytes(32).toString('hex');
const usd = micros => (micros / 1e6).toFixed(6);
const csv = rows => [header, ...rows.map(r => [r.date, r.employee, r.team, r.task, r.current, r.candidate, r.requests, usd(r.cost), usd(r.candidateCost), r.checked, r.passed, r.critical].join(','))].join('\n');
const row = (extra = {}) => ({ date: '2026-12-01', employee: 'Asha', team: 'Support', task: 'Reply', current: 'Large', candidate: 'Small',
  requests: 100, cost: 9000000, candidateCost: 1000000, checked: 100, passed: 100, critical: 0, ...extra });

test('team storage', { skip: missing, timeout: 240000 }, async t => {
  let adminUrl, appUrl, database, graph, superUrl;
  const query = async (url, text, values) => {
    const client = new Client({ connectionString: url });
    await client.connect();
    try { return (await client.query(text, values)).rows; } finally { await client.end(); }
  };
  const tenant = async (name, actor = 'owner@' + name) => {
    const id = await createTenant(adminUrl, name, actor);
    return store(database, { tenant: id, actor, key });
  };
  const nodes = async id => {
    const { records } = await graph.driver.executeQuery(`MATCH (n {tenantId: $id}) OPTIONAL MATCH (n)-[r]->(m)
      RETURN labels(n)[0] AS label, n.id AS id, properties(n) AS properties, collect(type(r) + ' ' + m.tenantId + ' ' + m.id) AS links`, { id }, { database: 'neo4j' });
    return records.map(record => { const node = record.toObject(); return JSON.stringify([node.label, node.id, Object.entries(node.properties).sort(), node.links.sort()]); }).sort();
  };

  try {
    const pgPort = start('postgres', 5432, '-e', 'POSTGRES_PASSWORD=' + password);
    const neoPort = start('neo4j', 7687, '-e', 'NEO4J_AUTH=neo4j/' + password);
    superUrl = `postgres://postgres:${password}@127.0.0.1:${pgPort}/postgres`;
    await until(() => query(superUrl, 'SELECT 1'));
    // Like a Neon owner role: it can create roles and bypass row security, but is no superuser.
    await query(superUrl, `CREATE ROLE platform_owner LOGIN CREATEROLE CREATEDB BYPASSRLS PASSWORD '${password}'`);
    await query(superUrl, 'CREATE DATABASE team OWNER platform_owner');
    adminUrl = `postgres://platform_owner:${password}@127.0.0.1:${pgPort}/team`;
    appUrl = `postgres://infermizer_app:${password}@127.0.0.1:${pgPort}/team`;

    await t.test('migrations run once and detect changes', async () => {
      const files = ['001_team_storage.sql', '002_gateway_results.sql', '003_accounts.sql', '004_no_passkeys.sql'];
      assert.deepEqual(await migrate(adminUrl, appUrl), files);
      assert.deepEqual(await migrate(adminUrl, appUrl), []);
      await assert.rejects(migrate(adminUrl, adminUrl), /infermizer_app/);
      await query(adminUrl, "UPDATE schema_migrations SET hash = 'other'");
      await assert.rejects(migrate(adminUrl, appUrl), /changed after/);
      await query(adminUrl, 'DELETE FROM schema_migrations');
      await assert.rejects(migrate(adminUrl, appUrl)); // The tables exist, so nothing is applied twice.
      for (const name of files) {
        const sql = fs.readFileSync(path.join(__dirname, '../migrations', name));
        await query(adminUrl, 'INSERT INTO schema_migrations (name, hash) VALUES ($1, $2)', [name, createHash('sha256').update(sql).digest('hex')]);
      }
    });

    await t.test('roles that can read every tenant are refused', async () => {
      await assert.rejects(connect(adminUrl), /every tenant/);
      await assert.rejects(connect(superUrl), /every tenant|role/);
      database = await connect(appUrl, { max: 3 });
    });

    await t.test('every table enforces row security', async () => {
      const open = await query(adminUrl, `SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE nspname = 'public' AND relkind = 'r' AND relname <> 'schema_migrations' AND NOT (relrowsecurity AND relforcerowsecurity)`);
      assert.deepEqual(open, []);
    });

    await t.test('an import gives the dashboard figures', async () => {
      const team = await tenant('figures'), text = demoCSV();
      assert.equal((await team.importCSV(text)).changed, parse(text).length);
      const stored = await team.recommendations({ days: 30 }), local = analyze(parse(text), { days: 30 });
      for (const field of ['cost', 'savings', 'projected', 'requests', 'start', 'end']) assert.equal(stored[field], local[field], field);
      const view = result => result.workloads.map(w => [w.task, w.current, w.candidate, w.status, w.cost, w.candidateCost, w.savings, w.checked, w.passed, w.critical, w.bound].join()).sort();
      assert.deepEqual(view(stored), view(local));
      assert.ok(stored.workloads.every(item => /^p-[0-9a-f]{16}$/.test(item.employee) && item.id));
      assert.deepEqual(stored.series, local.series);
    });

    await t.test('a repeated import changes nothing, and a correction replaces', async () => {
      const team = await tenant('repeat'), text = csv([row(), row({ task: 'Notes' })]);
      const total = async () => { const r = await team.recommendations(); return [r.cost, r.requests, r.workloads.length]; };
      await team.importCSV(text);
      const before = await total();
      assert.deepEqual(await team.importCSV(text), { rows: 2, changed: 0, skipped: 0, checksKept: 0, repeated: true });
      assert.equal((await team.importCSV(text + '\n')).changed, 0); // Another file with the same values.
      assert.deepEqual(await total(), before);
      assert.equal((await team.importCSV(csv([row({ cost: 5000000 })]))).changed, 1);
      assert.deepEqual(await total(), [14000000, 200, 2]);
      assert.equal((await team.importCSV(csv([row({ candidate: 'Tiny' })]))).changed, 1);
      assert.deepEqual(await total(), before);
      assert.equal((await team.importCSV(text)).changed, 1); // The first file again, after other changes.
      assert.deepEqual(await total(), before);
      await Promise.all(['Small', 'Tiny', 'Small', 'Tiny'].map((candidate, i) => team.importCSV(csv([row({ candidate, requests: 100 + i })]))));
      assert.equal((await total())[2], 2);
      await assert.rejects(team.importCSV(csv([row({ passed: 101 })])), /Row 2/);
    });

    await t.test('tenants are separate, even with a missing filter and shared connections', async () => {
      const a = await tenant('alpha'), b = await tenant('beta');
      await a.importCSV(csv([row()]));
      await b.importCSV(csv([row({ cost: 3000000 }), row({ task: 'Notes', cost: 3000000 })]));
      const single = await connect(appUrl, { max: 1 });
      try {
        const all = 'SELECT DISTINCT tenant_id FROM usage_daily';
        for (const { tenant: id } of [a, b, a]) {
          assert.deepEqual((await single.withTenant(id, client => client.query(all))).rows, [{ tenant_id: id }]);
          assert.equal((await single.pool.query(all)).rowCount, 0); // The same connection, after the transaction.
        }
        await assert.rejects(single.withTenant(a.tenant, async client => { await client.query('SELECT 1'); throw new Error('stop'); }), /stop/);
        assert.equal((await single.pool.query(all)).rowCount, 0);
        await single.withTenant(a.tenant, async client => {
          assert.equal((await client.query('UPDATE usage_daily SET requests = 999')).rowCount, 1);
          assert.equal((await client.query('DELETE FROM employees WHERE tenant_id = $1', [b.tenant])).rowCount, 0);
          await client.query('SAVEPOINT s');
          await assert.rejects(client.query('INSERT INTO teams (tenant_id, name) VALUES ($1, $2)', [b.tenant, 'Intruder']), { code: '42501' });
          await client.query('ROLLBACK TO s');
        });
        // Foreign keys ignore row security, so a reference to the other tenant must fail by itself.
        const [other] = await query(adminUrl, 'SELECT id FROM workloads WHERE tenant_id = $1 LIMIT 1', [b.tenant]);
        await assert.rejects(single.withTenant(a.tenant, client => client.query(
          "INSERT INTO decisions (tenant_id, workload_id, action, evidence, actor) VALUES ($1, $2, 'keep', '{}', 'x')", [a.tenant, other.id])), { code: '23503' });
        await assert.rejects(a.decide(other.id, 'keep'), /not found/);
      } finally { await single.close(); }
      const results = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).recommendations()));
      results.forEach((result, i) => assert.equal(result.workloads.length, i % 2 ? 1 : 2));
      assert.equal((await b.recommendations()).cost, 6000000);
      await assert.rejects(store(database, { tenant: b.tenant, actor: a.tenant, key }).recommendations(), /may not/);
      await assert.rejects(store(database, { tenant: "x' OR 1=1", actor: 'x', key }).recommendations(), /Invalid tenant/);
      assert.equal((await query(adminUrl, 'SELECT DISTINCT pseudonym FROM employees WHERE tenant_id IN ($1, $2)', [a.tenant, b.tenant])).length, 2);
    });

    await t.test('viewers can read only', async () => {
      const team = await tenant('roles');
      await team.importCSV(csv([row()]));
      await setMember(adminUrl, team.tenant, 'viewer', 'viewer');
      const viewer = store(database, { tenant: team.tenant, actor: 'viewer', key });
      const { workloads: [item] } = await viewer.recommendations();
      for (const work of [() => viewer.importCSV(csv([row()])), () => viewer.decide(item.id, 'keep'), () => viewer.erase('Asha')]) await assert.rejects(work(), /may not/);
    });

    await t.test('several candidates for one task need stronger evidence for a move', async () => {
      const team = await tenant('candidates'), tested = (candidate, date) => row({ candidate, date, checked: 40, passed: 40 });
      await team.importCSV(csv([tested('Small', '2026-12-01')]));
      const [first] = (await team.recommendations()).workloads;
      assert.equal((await team.decide(first.id, 'keep')).evidence.status, 'Totals only');
      await team.importCSV(csv([tested('Tiny', '2026-12-02'), tested('Medium', '2026-12-03')]));
      const { workloads } = await team.recommendations(), later = workloads.find(item => item.candidate === 'Medium');
      // The first one was chosen alone and keeps its result. The later ones must prove much more.
      for (const [item, status, place] of [[first, 'Totals only', 1], [later, 'More samples needed', 3]]) {
        const { evidence } = await team.decide(item.id, 'keep'), shown = workloads.find(other => other.id === item.id);
        assert.deepEqual([evidence.status, evidence.compared], [status, 3]);
        assert.deepEqual([shown.status, shown.place, shown.bound], [status, place, evidence.bound]);
      }
      await assert.rejects(team.importCSV(header + ',compared\n2026-12-04,Asha,Support,Reply,Large,Small,100,9,1,100,100,0,3'), /several models/);
    });

    await t.test('decisions keep their evidence, and the audit log cannot be edited', async () => {
      const team = await tenant('decisions');
      await team.importCSV(csv([row(), row({ task: 'Notes', passed: 50 })]));
      const items = Object.fromEntries((await team.recommendations()).workloads.map(item => [item.task, item.id]));
      await assert.rejects(team.decide(items.Reply, 'move'), /daily totals/);
      assert.equal((await team.decide(items.Reply, 'move', { reason: 'Read the checks' })).override, true);
      await assert.rejects(team.decide(items.Notes, 'move'), /below quality target/);
      assert.equal((await team.decide(items.Notes, 'move', { reason: 'Pilot with review' })).override, true);
      await team.importCSV(csv([row({ passed: 10 })]));
      const saved = await query(adminUrl, 'SELECT evidence FROM decisions WHERE workload_id = $1', [items.Reply]);
      assert.equal(saved[0].evidence.passed, 100);
      const log = await query(adminUrl, 'SELECT action, detail FROM audit_log WHERE tenant_id = $1 ORDER BY id', [team.tenant]);
      assert.deepEqual(log.map(entry => entry.action), ['create tenant', 'import', 'decide', 'decide', 'import']);
      assert.ok(!JSON.stringify(log).includes('Pilot'));
      for (const text of ["UPDATE audit_log SET actor = 'x'", 'DELETE FROM audit_log', 'TRUNCATE audit_log', "UPDATE decisions SET action = 'keep'", 'DELETE FROM decisions',
        'ALTER TABLE audit_log DISABLE ROW LEVEL SECURITY', "INSERT INTO tenants (name) VALUES ('x')", "UPDATE members SET user_id = 'x'", "UPDATE sessions SET expires_at = now()"]) {
        await assert.rejects(database.withTenant(team.tenant, client => client.query(text)), { code: '42501' }, text);
      }
    });

    await t.test('retention removes old usage and idle people', async () => {
      const team = await tenant('retention'), today = new Date().toISOString().slice(0, 10);
      await team.importCSV(csv([row({ date: '2020-01-01' }), row({ date: '2020-01-01', employee: 'Omar' }), row({ date: today })]));
      assert.deepEqual(await team.retain(30), { rows: 2, people: 1, gateway: 0, critical: 0 });
      assert.equal((await team.recommendations()).requests, 100);
      await team.importCSV(csv([row({ date: '2020-01-01', passed: 90, critical: 3 })]));
      assert.equal((await team.retain(30)).critical, 3);
    });

    await t.test('a decision sees the critical failure of another person, as the list does', async () => {
      const team = await tenant('shared-failure');
      await team.importCSV(csv([row({ employee: 'Asha' }), row({ employee: 'Ben', passed: 99, critical: 1 })]));
      const { workloads } = await team.recommendations(), item = workloads.find(work => work.critical === 0);
      assert.equal(item.status, 'Critical failure');
      assert.equal((await team.decide(item.id, 'keep')).evidence.status, 'Critical failure');
    });

    await t.test('an import does not remove checks or critical failures by accident', async () => {
      const team = await tenant('checks kept'), first = async () => (await team.recommendations()).workloads.find(item => item.candidate === 'Small');
      await team.importCSV(csv([row({ passed: 90, critical: 2 }), row({ date: '2026-12-02' })]));
      const bare = { checked: 0, passed: 0, critical: 0 };
      assert.equal((await team.importCSV(csv([row({ ...bare, cost: 7000000 })]))).checksKept, 1);
      const item = await first();
      assert.deepEqual([item.cost, item.checked, item.passed, item.critical, item.status], [16000000, 200, 190, 2, 'Critical failure']);
      await assert.rejects(team.importCSV(csv([row({ ...bare, requests: 50 })])), /fewer requests than the stored checks/);
      const fixed = csv([row({ passed: 100 })]), other = csv([row({ candidate: 'Tiny' })]);
      for (const text of [fixed, other]) await assert.rejects(team.importCSV(text), /remove stored critical failures: 2026-12-01 Reply/);
      assert.equal((await first()).critical, 2);
      await team.importCSV(fixed, { replaceCritical: true });
      assert.equal((await first()).critical, 0);
      await team.importCSV(other);
    });

    await t.test('results of a real gateway are saved once and give the same figures', async () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-gateway-files-')), provider = await mockProvider(() => ({ text: '{"ok":true}' }));
      const secrets = { client: 'c'.repeat(40), admin: 'a'.repeat(40) };
      const settings = small => configure({ port: 0, dataDir: folder, providers: { p: { url: provider.url } }, models: { Large: { provider: 'p', model: 'big', price: { input: 3, output: 15 } }, Small: { provider: 'p', model: small, price: { input: 0.2, output: 1 } } },
        shadow: { sample: 1, candidates: { Large: ['Small'] } }, rollout: { steps: [0.5, 1], requests: 25, stepSeconds: 0, latencyRatio: 0, recheck: 0, split: 'random' } });
      const session = async (small, work) => {
        const gateway = createGateway(settings(small), secrets), base = 'http://127.0.0.1:' + await gateway.listen();
        const call = async (url, token, body, tags) => (await fetch(base + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { authorization: 'Bearer ' + token, ...(body && { 'content-type': 'application/json' }), ...tags } })).json();
        const send = async (count, label) => { for (let i = 0; i < count; i++) await call('/v1/chat/completions', secrets.client, { model: 'Large', messages: [{ role: 'user', content: label + ' ' + String.fromCharCode(97 + i % 26, 97 + Math.floor(i / 26)) }] }, { 'x-infermizer-employee': 'Asha', 'x-infermizer-team': 'Support', 'x-infermizer-task': 'Reply' }); await gateway.settled(); };
        try { return await work({ send, admin: (url, body) => call('/api/' + url, secrets.admin, body) }); } finally { await gateway.close(); }
      };
      const route = { task: 'Reply', current: 'Large', candidate: 'Small' };
      try {
        assert.throws(() => readGateway(folder), /No gateway results/);
        const live = await session('tiny', async ({ send, admin }) => {
          await admin('promote', route); // Refused, because there is no evidence yet.
          await send(45, 'before ');
          await admin('promote', route);
          for (let i = 0; i < 20 && !(await admin('status')).routes.some(item => item.state === 'complete'); i++) await send(20, 'during ' + i + ' ');
          await admin('rollback', { ...route, reason: 'Asked for by the support team' });
          return (await admin('status')).costs.find(row => row.served === 'Small');
        });
        const team = await tenant('gateway'), results = gatewayResults(team), first = await results.save(readGateway(folder));
        assert.deepEqual(first, { events: 5, costs: 2, checks: 1 });
        assert.deepEqual(await results.save(readGateway(folder)), { events: 0, costs: 0, checks: 0 });
        const [saved] = await results.savings();
        assert.ok(live.savingMicros > 0);
        assert.deepEqual([saved.requests, saved.costMicros, saved.savingMicros], [live.requests, live.costMicros, live.savingMicros]);
        const log = await results.switches(7);
        assert.deepEqual(log.map(item => [item.action, item.automatic]), [['roll back', false], ['complete', true], ['advance', true], ['promote', false], ['refuse', false]]);
        assert.equal(log[0].reason, 'Asked for by the support team');

        // Lost files give smaller counts for the same day. The stored counts stay.
        const files = readGateway(folder), less = structuredClone(files);
        for (const item of [...less.costs, ...less.checks]) for (const day of Object.values(item.days)) for (const field of Object.keys(day)) day[field] = field === 'requests' || field === 'pairs' || field === 'passed' ? 1 : 0;
        assert.deepEqual(await results.save(less), { events: 0, costs: 0, checks: 0 });
        assert.deepEqual((await results.savings())[0], saved);

        // The name now points to another model. Its answers must not be added to the old ones.
        await session('other', async ({ send, admin }) => { await admin('promote', { ...route, override: 'Test of the new model' }); await send(30, 'after '); });
        fs.appendFileSync(path.join(folder, 'rollouts.jsonl'), '{"half');
        await results.save(readGateway(folder));
        const both = await results.savings();
        assert.equal(both.length, 2);
        assert.ok(both.some(item => item.costMicros === saved.costMicros));
        assert.ok((await results.switches()).some(item => item.override && item.reason === 'Test of the new model'));
        // The same files under another name belong to another gateway.
        assert.ok((await results.save(readGateway(folder), 'second')).events >= 5);

        const other = gatewayResults(await tenant('no-gateway'));
        assert.deepEqual([await other.savings(), await other.switches()], [[], []]);
        await setMember(adminUrl, team.tenant, 'reader', 'viewer');
        const reader = gatewayResults(store(database, { tenant: team.tenant, actor: 'reader', key }));
        // The gateway itself has forgotten the old model by now, so the second name has only the new one.
        assert.equal((await reader.savings()).length, 3);
        await assert.rejects(reader.save(readGateway(folder)), /may not/);
        await assert.rejects(team.inside('admin', client => client.query('DELETE FROM gateway_events')), /permission denied/);
        await assert.rejects(team.inside('admin', client => client.query("UPDATE gateway_events SET reason = 'x'")), /permission denied/);
        const text = JSON.stringify(await team.inside('viewer', async client => [(await client.query('SELECT * FROM gateway_events')).rows, (await client.query('SELECT * FROM gateway_costs')).rows]));
        assert.doesNotMatch(text, /Asha|before 1|127\.0\.0\.1/);
      } finally { provider.close(); fs.rmSync(folder, { recursive: true }); }
    });

    await t.test('everything above works before Neo4j is connected', () => assert.equal(graph, undefined));
    graph = await until(() => connectGraph({ uri: 'bolt://127.0.0.1:' + neoPort, password }));

    await t.test('graph answers, updates and rebuild', async () => {
      const team = await tenant('graph'), other = await tenant('graph-other'), ask = graphQueries(team, graph);
      const few = { checked: 10, passed: 10 };
      const rows = [row({ employee: 'Asha' }), row({ employee: 'Omar', ...few }), row({ employee: 'Lee', task: 'Refund mail', ...few }), row({ employee: 'Kim', task: 'Refund mail', ...few, cost: 8000000 }),
        row({ employee: 'Eli', task: 'Debugging', ...few }), row({ employee: 'Zoe', task: 'Notes', current: 'Medium', candidate: 'Tiny', ...few })];
      await team.importCSV(csv(rows));
      await other.importCSV(csv(rows));
      const list = (await team.recommendations()).workloads;
      const id = (task, n = 0) => list.filter(item => item.task === task && item.checked === 10)[n].id;
      const mover = list.find(item => item.task === 'Reply' && item.checked === 100);
      await team.decide(mover.id, 'move', { reason: 'Reviewed' });
      const [foreign] = (await other.recommendations()).workloads.filter(item => item.checked === 100);
      await other.decide(foreign.id, 'move', { reason: 'Reviewed' });
      for (const each of [team, other]) {
        await each.setTraits('Reply', ['customer text', 'short']);
        await each.setTraits('Refund mail', ['customer text', 'short', 'amounts']);
        await each.setTraits('Debugging', ['code']);
        await each.setFallback('Large', 'Medium');
        await each.setFallback('Small', 'Large');
        await sync(each, graph);
      }
      assert.deepEqual(await sync(team, graph), { workloads: 0, removed: 0 });

      const peers = await ask.peers(id('Refund mail'));
      assert.deepEqual(peers.map(p => [p.workload, p.employee, p.task, p.similarity]), [[mover.id, mover.employee, 'Reply', 0.67]]);
      assert.deepEqual(await ask.peers(id('Debugging')), []);

      const affected = await ask.affected('Medium');
      assert.equal(affected.length, 6);
      assert.deepEqual([affected[0].task, affected[0].role, affected[0].steps], ['Notes', 'current', 0]);
      assert.ok(affected.slice(1).every(item => item.through === 'Large' && item.steps === 1));
      assert.equal(affected[1].costMicros, 9000000);
      assert.deepEqual((await ask.affected('Tiny')).map(item => item.role), ['candidate']);

      const next = await ask.nextChecks();
      assert.deepEqual(next.map(item => [item.task, item.informs]).sort(), [['Refund mail', 2], ['Reply', 2]]);
      assert.equal(next.find(item => item.task === 'Reply').costMicros, 17000000);

      const updated = await nodes(team.tenant), untouched = await nodes(other.tenant);
      assert.ok(updated.length > 10 && !updated.join().includes(other.tenant));
      assert.ok(!/p-[0-9a-f]{16}|Asha/.test(updated.join()));
      await sync(team, graph, { all: true });
      assert.deepEqual(await nodes(team.tenant), updated);
      assert.deepEqual(await nodes(other.tenant), untouched);

      const erased = await team.erase('Asha');
      assert.deepEqual([erased.found, erased.workloads], [true, 1]);
      assert.deepEqual(await ask.peers(id('Refund mail')), []); // Hidden at once, before the graph is updated.
      const failing = { database: 'neo4j', driver: { session: () => ({ executeWrite: async () => { throw new Error('down'); }, close: async () => {} }) } };
      await assert.rejects(sync(team, failing), /down/); // The change must wait, not get lost.
      assert.deepEqual(await sync(team, graph), { workloads: 0, removed: 1 });
      const after = await nodes(team.tenant);
      assert.ok(!after.join().includes(mover.id));
      for (const table of ['employees', 'workloads', 'usage_daily', 'decisions', 'audit_log', 'imports']) {
        const found = await query(adminUrl, `SELECT * FROM ${table} WHERE tenant_id = $1`, [team.tenant]);
        assert.ok(!JSON.stringify(found).includes(erased.pseudonym), table);
      }
      assert.equal((await query(adminUrl, 'SELECT 1 FROM decisions WHERE tenant_id = $1', [team.tenant])).length, 0);
      assert.deepEqual(await team.importCSV(csv(rows)), { rows: 5, changed: 0, skipped: 1, checksKept: 0, repeated: true });
      assert.equal((await team.importCSV(csv(rows) + '\n')).skipped, 1);
      assert.equal((await team.recommendations()).workloads.length, 5);
      await sync(team, graph, { all: true });
      assert.deepEqual(await nodes(team.tenant), after);
    });

    await t.test('command line', async () => {
      const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-')), file = path.join(folder, 'usage.csv');
      fs.writeFileSync(file, csv([row(), row({ employee: 'Omar', checked: 10, passed: 10 })]));
      const env = { PATH: process.env.PATH, DATABASE_ADMIN_URL: adminUrl, DATABASE_URL: appUrl, INFERMIZER_PSEUDONYM_KEY: key, INFERMIZER_USER: 'cli' };
      const cli = (...args) => { const { status, stdout, stderr } = spawnSync(process.execPath, [path.join(__dirname, '../cli.js'), ...args], { env, encoding: 'utf8' }); return { status, text: stdout + stderr }; };
      try {
        assert.match(cli('migrate').text, /up to date/);
        env.INFERMIZER_TENANT = cli('tenant', '--name', 'CLI', '--owner', 'cli').text.trim();
        assert.match(cli('import', file).text, /2 rows read, 2 changed/);
        const report = cli('recommendations').text;
        assert.match(report, /Daily totals.*\$18\.00/);
        const id = /([0-9a-f-]{36}) {2}Totals only/.exec(report)[1];
        assert.match(cli('decide', id, 'move').text, /--reason/);
        assert.match(cli('decide', id, 'move', '--reason', 'Reviewed').text, /Recorded: move/);
        assert.match(cli('gateway', folder).text, /No gateway results/);
        fs.writeFileSync(path.join(folder, 'costs.json'), JSON.stringify([['Large', 40, 400000], ['Small', 30, 30000]].map(([served, requests, costMicros]) => ({ task: 'Reply', asked: 'Large', served, targets: 'a\n' + (served === 'Large' ? 'a' : 'b'), days: { '2026-12-01': { requests, priced: requests, costMicros } } }))));
        assert.match(cli('gateway', folder).text, /0 log entries, 2 days of costs/);
        assert.match(cli('savings').text, /Saved about \$0\.27\n.*30 requests {2}cost \$0\.03 {2}saved about \$0\.27/);
        assert.match(cli('switches').text, /Nothing yet/);
        assert.match(cli('graph', 'next').text, /NEO4J_URI/);
        Object.assign(env, { NEO4J_URI: 'bolt://127.0.0.1:1', NEO4J_PASSWORD: password });
        const offline = cli('erase', 'Nobody');
        assert.equal(offline.status, 3);
        assert.match(offline.text, /No stored data[^]*graph sync/);
        env.NEO4J_URI = 'bolt://127.0.0.1:' + neoPort;
        assert.match(cli('graph', 'rebuild').text, /2 workloads written/);
        assert.match(cli('graph', 'peers', cli('recommendations').text.match(/([0-9a-f-]{36}) {2}More/)[1]).text, /similarity 1/);
        assert.match(cli('erase', 'Asha').text, /Erased 1 workload/);
        const wrong = cli('recommendations', '--tenant', randomUUID());
        assert.equal(wrong.status, 1);
        assert.match(wrong.text, /may not/);
        env.DATABASE_URL = appUrl.replace(password, 'wrong');
        assert.ok(!cli('recommendations').text.includes(password));
      } finally { fs.rmSync(folder, { recursive: true }); }
    });
  } finally {
    await graph?.close();
    await database?.close();
    stop();
  }
});
