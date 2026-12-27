'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { createHmac } = require('node:crypto');
const { once } = require('node:events');
const { parse } = require('../src/usage');
const { analyze } = require('../src/engine');
const { client, pages, Stop } = require('./client');
const { money, text } = require('./money');
const { readMap } = require('./map');
const { windows, gatewayAddress, sources } = require('./sources');
const { main, combine } = require('./run');

// All data here is invented. The server plays a vendor on this computer.
const secret = 'test-key-0123456789', now = Date.parse('2026-12-20T12:00:00Z');
const env = { INFERMIZER_PSEUDONYM_KEY: 'k'.repeat(32), INFERMIZER_TENANT: 'tenant-1', ANTHROPIC_ANALYTICS_KEY: secret, OPENAI_ADMIN_KEY: secret, LITELLM_KEY: secret };
const map = { tasks: { key_a: { task: 'Ticket routing', team: 'Support' }, space_b: { task: 'Reports', team: 'Finance' }, 'task:triage': { task: 'Triage', team: 'Support' } },
  candidates: { 'large-model': 'small-model' },
  prices: { 'large-model': { input: 5, output: 25, cachedInput: 0.5, cacheWrite: 6.25 }, 'small-model': { input: 1, output: 5, cachedInput: 0.1, cacheWrite: 1.25 } } };
const pseudonym = label => 'p-' + createHmac('sha256', env.INFERMIZER_PSEUDONYM_KEY).update('tenant-1\n' + label).digest('hex').slice(0, 16);

async function vendor(t, reply) {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://vendor');
    seen.push({ url, path: url.pathname, query: url.searchParams, headers: req.headers });
    const { status = 200, headers = {}, body = {} } = reply({ url, path: url.pathname, query: url.searchParams, number: seen.length });
    res.writeHead(status, headers);
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { base: 'http://127.0.0.1:' + server.address().port, seen };
}

async function run(t, source, fake, { mapping = map, from = '2026-12-17', to = '2026-12-17', settings = env, extra = {} } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'map.json'), out = path.join(folder, 'usage.csv'), lines = [];
  fs.writeFileSync(file, JSON.stringify(mapping));
  const problem = await main(['--source', source, '--from', from, '--to', to, '--map', file, '--out', out],
    { env: settings, now, print: line => lines.push(line), connection: { base: fake.base, sleep: async () => {}, ...extra } }).then(() => null, error => error);
  const csv = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
  return { problem, csv, rows: csv && parse(csv), said: lines.join('\n'), files: fs.readdirSync(folder), folder };
}

const actor = { type: 'user_actor', user_id: 'user_1', email_address: 'asha@example.com', name: 'Asha Example', deleted: false };
const group = fields => ({ actor, model: 'large-model', api_key_id: 'key_a', workspace_id: 'space_a', service_tier: 'standard', cost_type: null, ...fields });
const span = { starting_at: '2026-12-17T00:00:00Z', ending_at: '2026-12-18T00:00:00Z' };
const used = (fields, usage) => ({ ...span, group: group(fields), usage: { uncached_input_tokens: 200000, cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 50000 },
  cache_read_input_tokens: 1000000, output_tokens: 40000, requests: 120, ...usage } });
const charged = (fields, amount) => ({ ...span, group: group({ cost_type: 'tokens', ...fields }), cost: { currency: 'USD', amount, list_amount: amount, requests: null } });
const page = (data, more) => ({ body: { data, has_more: Boolean(more), next_page: more ?? null, data_refreshed_at: '2026-12-19T06:00:00Z' } });

test('Anthropic: billed cost, pages, other charges and unlabelled usage', async t => {
  const usage = [used(), used({ actor: { type: 'service_account_actor', service_account_id: 'svac_1' }, api_key_id: null, workspace_id: 'space_b' }),
    used({ api_key_id: 'key_unknown' }), used({ service_tier: 'priority' }, { requests: 7 }), used({ model: null })];
  const cost = [charged({}, '232.500000'), charged({ cost_type: 'web_search' }, '1.000000'), charged({ api_key_id: 'key_unknown' }, '232.500000'),
    charged({ actor: { type: 'service_account_actor', service_account_id: 'svac_1' }, api_key_id: null, workspace_id: 'space_b' }, '232.500000'), charged({ model: null, cost_type: 'code_execution' }, '50.000000')];
  const fake = await vendor(t, ({ path, query }) => {
    if (path.endsWith('/cost')) return page(cost);
    return query.get('page') ? page(usage.slice(2)) : page(usage.slice(0, 2), 'next');
  });
  const { problem, csv, rows, said } = await run(t, 'anthropic', fake);
  assert.equal(problem, null);
  assert.deepEqual(fake.seen[0].query.getAll('group_by[]'), ['actor', 'model', 'api_key_id', 'workspace_id', 'service_tier']);
  assert.equal(fake.seen[0].query.get('ending_at'), '2026-12-18T00:00:00.000Z');
  assert.equal(fake.seen[0].headers['x-api-key'], secret);
  const routing = rows.find(row => row.task === 'Ticket routing'), reports = rows.find(row => row.task === 'Reports'), open = rows.find(row => row.task === 'Unlabelled');
  // 0.2M + 1M cached + 0.05M written + 0.04M output at the small model's prices, plus the same web search.
  assert.deepEqual([routing.employee, routing.team, routing.requests, routing.cost, routing.candidateCost], [pseudonym('anthropic:user_1'), 'Support', 120, 2335000, 572500]);
  assert.deepEqual([reports.employee, reports.team, reports.cost], [pseudonym('anthropic:svac_1'), 'Finance', 2325000]);
  assert.deepEqual([open.candidate, open.cost, open.candidateCost], ['No candidate', 2325000, 2325000]);
  for (const hidden of ['asha', 'Asha', 'user_1', 'key_a', secret]) assert.ok(!csv.includes(hidden) && !said.includes(hidden), hidden);
  assert.match(said, /7 requests are left out/);
  assert.match(said, /\$0\.50 of the bill/);
  assert.match(said, /key_unknown/);
  // Nothing can be recommended before somebody checks the answers.
  const result = analyze(rows);
  assert.equal(result.savings, 0);
  assert.deepEqual(result.workloads.map(item => item.status).sort(), ['More samples needed', 'More samples needed', 'No savings']);
});

test('OpenAI: billed cost where it fits, calculated cost where it does not', async t => {
  const start = Date.parse('2026-12-17') / 1000;
  const row = fields => ({ object: 'organization.usage.completions.result', input_tokens: 500000, input_cached_tokens: 100000, output_tokens: 100000, num_model_requests: 50,
    user_id: 'user-a', project_id: 'proj_a', api_key_id: 'key_a', model: 'large-model', ...fields });
  const bucket = results => ({ body: { object: 'page', data: [{ object: 'bucket', start_time: start, end_time: start + 86400, results }], has_more: false, next_page: null } });
  const line = (type, value) => ({ amount: { value, currency: 'usd' }, line_item: 'x', model: 'large-model', token_type: type, user_id: 'user-a', api_key_id: 'key_a', project_id: null });
  const costs = [line('input', 1.7), line('output', 0.1), line('output', 0.2), { ...line(null, 3), model: null }];
  const answers = (path, usage) => path.endsWith('costs') ? bucket(costs) : bucket(usage);

  const billed = await vendor(t, ({ path }) => answers(path, [row(), row({ user_id: null, input_tokens: 0, input_cached_tokens: 0, output_tokens: 1 })]));
  const first = await run(t, 'openai', billed);
  assert.equal(first.problem, null);
  assert.equal(billed.seen[0].headers.authorization, 'Bearer ' + secret);
  assert.deepEqual(billed.seen[0].query.getAll('group_by'), ['user_id', 'project_id', 'api_key_id', 'model']);
  const person = first.rows.find(item => item.employee.startsWith('p-'));
  assert.deepEqual([person.employee, person.cost, person.candidateCost], [pseudonym('openai:user-a'), 2000000, 910000]);
  assert.deepEqual(first.rows.find(item => item.employee === 'Unattributed Support').cost, 25);
  assert.match(first.said, /\$3\.00 of the bill/);
  assert.match(first.said, /current cost of 50 requests is calculated/);

  // Two projects share one charge, so the exact share is unknown.
  const shared = await vendor(t, ({ path }) => answers(path, [row(), row({ project_id: 'proj_b' })]));
  assert.equal((await run(t, 'openai', shared)).rows[0].cost, 2 * 4550000);

  const plain = await vendor(t, ({ path }) => path.endsWith('costs') ? { status: 400 } : bucket([row()]));
  const last = await run(t, 'openai', plain);
  assert.equal(last.rows[0].cost, 4550000);
  assert.match(last.said, /cannot split its costs/);
});

test('LiteLLM: splits busy hours, uses tags and skips calls without a model', async t => {
  const log = (time, fields) => ({ request_id: time, user: 'asha@example.com', api_key: 'hash', team_id: 'team', model: 'large-model', prompt_tokens: 1000, completion_tokens: 100, spend: 1e-7,
    startTime: time, request_tags: ['task:triage'], metadata: { usage_object: { prompt_tokens_details: { cached_tokens: 400 }, cache_creation_input_tokens: 100 } }, cache_hit: 'False', status: 'success', ...fields });
  const logs = [log('2026-12-17T00:00:00Z'), log('2026-12-17T12:00:00.000000+00:00', { request_tags: '["task:triage"]' }), log('2026-12-17 23:59:59.900'), log('2026-12-18T00:00:00Z'),
    log('2026-12-17T13:00:00Z', { cache_hit: 'True' }), log('2026-12-17T13:00:01Z', { status: 'failure' }), log('2026-12-17T13:00:02Z', { model: '' })];
  const time = value => Date.parse(/Z|\+/.test(value) ? value : value.replace(' ', 'T') + 'Z');
  const fake = await vendor(t, ({ query }) => {
    const found = logs.filter(row => time(row.startTime) >= time(query.get('start_date')) && time(row.startTime) <= time(query.get('end_date')));
    return { body: { data: found.slice(0, 3), total: found.length, total_is_capped: false } };
  });
  const { problem, csv, rows, said } = await run(t, 'litellm', fake);
  assert.equal(problem, null);
  assert.ok(fake.seen.length > 1);
  assert.equal(rows.length, 1);
  // Three tiny amounts of $0.0000001 stay exact: together they round to 0 micros.
  assert.deepEqual([rows[0].task, rows[0].employee, rows[0].requests, rows[0].cost, rows[0].candidateCost], ['Triage', pseudonym('litellm:asha@example.com'), 3, 0, 3495]);
  assert.ok(!csv.includes('asha'));
  assert.match(said, /1 failed requests/);
  assert.match(said, /1 requests answered from/);

  const busy = await vendor(t, () => ({ body: { data: [], total: 5000, total_is_capped: false } }));
  assert.match((await run(t, 'litellm', busy)).problem.message, /One second/);
});

test('limits and faults are tried again, and an old cursor starts the pages again', async t => {
  const delays = [];
  const extra = { sleep: async time => { delays.push(time); } };
  const fake = await vendor(t, ({ path, query, number }) => number === 1 ? { status: 429, headers: { 'retry-after': '7' } } : number === 2 ? { status: 503 }
    : path.endsWith('/cost') ? page([charged({}, '100')]) : number === 4 ? { status: 410 } : query.get('page') ? page([used({ model: 'other-model' })]) : page([used()], 'next'));
  const { problem, rows } = await run(t, 'anthropic', fake, { extra });
  assert.equal(problem, null);
  assert.deepEqual(delays, [7000, 2000]);
  assert.equal(rows.reduce((sum, row) => sum + row.requests, 0), 240, 'no page counts twice');
});

test('no file remains after a failure, and no message shows the key or vendor text', async t => {
  const cases = [
    [{ status: 401, body: 'bad key ' + secret }, /key was refused/], [{ status: 403 }, /may not read usage/], [{ status: 500, body: secret }, /did not answer after 6/],
    [{ status: 429, headers: { 'retry-after': '3600' } }, /wait 60 minutes/], [{ status: 302, headers: { location: 'http://127.0.0.1:1/' } }, /did not answer/],
    [{ body: 'not json' }, /not JSON/], [{ status: 410 }, /changed while it was read/], [{ body: { data: [], has_more: true, next_page: 'same' } }, /does not move forward/], [page([]), /No usage was found/]
  ];
  for (const [answer, message] of cases) {
    const fake = await vendor(t, () => answer);
    const { problem, files } = await run(t, 'anthropic', fake);
    assert.ok(problem instanceof Stop, String(problem?.stack));
    assert.match(problem.message, message);
    assert.ok(!problem.message.includes(secret));
    assert.deepEqual(files, ['map.json']);
  }
  // The first report arrives and the second one fails.
  const half = await vendor(t, ({ path }) => path.endsWith('/cost') ? { status: 500 } : page([used()]));
  assert.deepEqual((await run(t, 'anthropic', half)).files, ['map.json']);
});

test('refuse unsafe settings before any request', async t => {
  const fake = await vendor(t, () => page([]));
  const bad = [[{ from: '2026-12-18' }, /after --to/], [{ from: '2026-02-30' }, /as dates/], [{ to: '2026-12-21' }, /future/], [{ settings: { ...env, INFERMIZER_PSEUDONYM_KEY: 'short' } }, /PSEUDONYM_KEY/],
    [{ settings: { ...env, ANTHROPIC_ANALYTICS_KEY: '' } }, /ANTHROPIC_ANALYTICS_KEY/], [{ mapping: { ...map, prices: {} } }, /price for the candidate/]];
  for (const [change, message] of bad) assert.match((await run(t, 'anthropic', fake, change)).problem.message, message);
  assert.equal(fake.seen.length, 0);
  for (const url of ['http://gateway.example.com', 'https://user:pass@example.com', 'https://example.com/?key=1', 'file:///etc', undefined]) assert.throws(() => gatewayAddress(url), Stop);
  assert.equal(gatewayAddress('https://example.com/proxy/'), 'https://example.com/proxy');
  assert.equal(gatewayAddress('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  assert.deepEqual([sources.anthropic.base, sources.openai.base], ['https://api.anthropic.com', 'https://api.openai.com']);
});

test('amounts stay exact', () => {
  assert.equal(money('205.000000', 2), 2_050_000_000_000n);
  assert.equal(money(1e-7), 100_000n);
  assert.equal(money('-0.5'), -500_000_000_000n);
  assert.equal(Array.from({ length: 10 }, () => money(0.1)).reduce((a, b) => a + b), money(1));
  assert.equal(text(money('1234.5678915')), '1234.567892');
  for (const bad of ['', 'NaN', null, '1,5', Infinity]) assert.throws(() => money(bad));
});

test('split long periods into windows of 31 UTC days', () => {
  const list = windows(Date.parse('2026-01-01'), Date.parse('2026-03-05'));
  assert.deepEqual(list.map(pair => pair.map(time => new Date(time).toISOString().slice(0, 10))), [['2026-01-01', '2026-02-01'], ['2026-02-01', '2026-03-04'], ['2026-03-04', '2026-03-05']]);
});

test('a person in two teams stays one person, and odd model names fit the dashboard', () => {
  const record = (id, model, billed) => ({ day: '2026-12-17', person: 'a', ids: [id], model, requests: 1, billed, other: 0n, tokens: { input: 1 } });
  const result = combine([record('key_a', 'large-model', 5n), record('space_b', '@vendor/' + 'x'.repeat(90), 9n)], readMap(map), id => 'p-' + id);
  assert.deepEqual(result.rows.map(row => row.team), ['Finance', 'Finance']);
  assert.equal(result.several, 1);
  assert.ok(result.rows.some(row => row.current.startsWith('vendor/') && row.current.length === 80));
});

test('missing prices are listed together', () => {
  const record = { day: '2026-12-17', person: 'a', ids: ['key_a'], model: 'other', requests: 1, billed: null, other: 0n, tokens: { input: 1, output: 1 } };
  assert.throws(() => combine([record], readMap(map), id => id), /"other" input, "other" output/);
});

test('the map file is checked, and its example is valid', () => {
  readMap(JSON.parse(fs.readFileSync(path.join(__dirname, 'map.example.json'), 'utf8')));
  for (const bad of [null, [], { task: {} }, { tasks: { a: { task: '=x', team: 'b' } } }, { tasks: { a: { task: 'x' } } }, { prices: { a: { input: 1 } } }, { prices: { a: { input: '1', output: 1 } } },
    { prices: { a: { input: -1, output: 1 } } }, { prices: { a: { input: 1, output: 1 } }, candidates: { a: 'a' } }]) assert.throws(() => readMap(bad), Stop);
});

test('a reply without an end is stopped', async t => {
  const fake = await vendor(t, ({ number }) => ({ body: { data: [], has_more: true, next_page: 'p' + number } }));
  await assert.rejects(pages(client({ base: fake.base, headers: {} }), '/', [], 5), /does not move forward/);
});
