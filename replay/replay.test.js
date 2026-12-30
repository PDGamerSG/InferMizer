'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { isDeepStrictEqual } = require('node:util');
const { mockProvider } = require('../gateway/mock');
const { pseudonyms } = require('../connectors/run');
const { parsePairs, usageRows } = require('../src/judge');
const { tally } = require('../src/compare');
const { verdict } = require('../src/engine');
const { read } = require('./traces');
const { main, limitsFor, sample } = require('./run');
const word = i => i.toString(26).replace(/\d/g, digit => 'qrstuvwxyz'[digit]); // Another word for each number.

const sampleText = name => fs.readFileSync(path.join(__dirname, 'samples', name + (name === 'otlp' ? '.json' : '.jsonl')), 'utf8');
const original = () => JSON.parse(sampleText('openai'));
const env = { INFERMIZER_PSEUDONYM_KEY: 'x'.repeat(32), INFERMIZER_TENANT: 'acme' };
const privateText = 'PRIVATE-CONTENT-703';
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
function requests(n) {
  return Array.from({ length: n }, (_, i) => {
    const row = original();
    row.request.messages[1].content = privateText + ' ' + word(i);
    return row;
  });
}

test('A. All five samples preserve the same system message, settings, tools, answer and usage', () => {
  const expected = read(sampleText('openai')).records[0];
  assert.equal(expected.request.messages[0].role, 'system');
  assert.equal(expected.request.temperature, 0);
  assert.equal(expected.answer.tools[0].name, expected.request.tools[0].function.name);
  assert.deepEqual([expected.task, expected.input, expected.output, expected.cached, expected.milliseconds, expected.costMicros],
    ['Lookup', 100, 20, 10, 250, 500]);
  for (const format of ['pairs', 'openai', 'litellm', 'langfuse', 'otlp']) {
    for (const forced of [undefined, format]) {
      const result = read(sampleText(format), { format: forced });
      assert.deepEqual(result.skipped, []);
      assert.ok(isDeepStrictEqual(result.records, [expected]), format);
    }
  }
});

test('Task selection, connector codes and a fixed sample per task after removing repeats', () => {
  const rows = requests(20);
  for (const [i, row] of rows.entries()) {
    row.request.user = 'user-1';
    row.metadata.task = i < 10 ? 'A' : 'B';
    row.tags = ['queue:Returns'];
  }
  const records = read(lines([...rows, ...rows]), { taskFrom: 'metadata.task', env }).records;
  assert.equal(records[0].employee, pseudonyms('openai', env)('user-1'));
  assert.ok(!JSON.stringify(records).includes('user-1'));
  assert.equal(read(lines(rows), { taskFrom: 'tags.queue', env }).records[0].task, 'Returns');
  assert.equal(read(lines(rows), { task: 'Fixed', env }).records[0].task, 'Fixed');
  assert.equal(read(lines(rows), { taskFrom: 'metadata.absent', env }).records.length, 0);
  assert.equal(sample(records, 60).length, 20);
  const chosen = sample(records, 3);
  assert.equal(chosen.length, 6);
  assert.equal(chosen.filter(r => r.task === 'A').length, 3);
  assert.ok(isDeepStrictEqual(chosen, sample(records, 3)));
  assert.ok(chosen.some(row => rows.slice(3, 10).some(r => r.request.messages[1].content === row.request.messages[1].content)));
});

async function setup(t, count, reply = () => ({ tools: original().response.choices[0].message.tool_calls.map(c => c.function) })) {
  const server = await mockProvider(reply);
  const dir = fs.mkdtempSync(path.join(__dirname, '.test-'));
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const traces = path.join(dir, 'input'), out = path.join(dir, 'output'), config = path.join(dir, 'config');
  const model = { provider: 'local', price: { input: 0, output: 1 }, settings: { max_tokens: 20 } };
  const data = { providers: { local: { url: server.url } }, models: { small: model, medium: model }, shadow: { workers: 8 } };
  fs.writeFileSync(traces, lines(requests(count)));
  const save = () => fs.writeFileSync(config, JSON.stringify(data));
  save();
  const log = [], args = ['--config', config, '--traces', traces, '--out', out, '--task-from', 'metadata.task', '--candidates', 'small'];
  const run = (...extra) => main([...args, ...extra], { print: line => log.push(line), env });
  return { dir, traces, out, args, run, data, save, log, seen: server.seen, pairs: () => parsePairs(fs.readFileSync(out, 'utf8')) };
}

test('B. Judge and comparison read the pairs, with one copy per candidate and no current call', async t => {
  const x = await setup(t, 2, body => body.model === 'small' ? { tools: original().response.choices[0].message.tool_calls.map(c => c.function) } : { text: 'other' });
  x.args[x.args.length - 1] = 'small,medium';
  await x.run();
  assert.deepEqual(x.seen.map(c => c.body.model).sort(), ['medium', 'medium', 'small', 'small']);
  assert.ok(x.seen.every(c => c.body.tools.length && !c.body.metadata && c.body.temperature === 0));
  const pairs = x.pairs();
  assert.equal(pairs.length, 4);
  assert.deepEqual(tally(pairs).map(r => [r.candidate, r.passed, r.checked]).sort(), [['medium', 0, 2], ['small', 2, 2]]);
  assert.ok(usageRows(pairs).every(row => row.cost === 1000 && row.candidateCost === 40));
  assert.ok(x.log.some(line => /small.*2 of 2.*0\.02.*0\.50.*ms/.test(line)));
  assert.ok(!x.log.join('').includes(privateText));
  for (const name of fs.readdirSync(x.dir).filter(n => n.startsWith('output'))) assert.equal(fs.statSync(path.join(x.dir, name)).mode & 0o777, 0o600);
});

test('C. Eight workers share the cap, keep timeout charges and resume only unfinished work', async t => {
  let active = 0, peak = 0;
  const x = await setup(t, 12, async () => {
    peak = Math.max(peak, ++active);
    // Hold all eight connections open until the client times out.
    if (active <= 8) await new Promise(() => {});
    return { text: 'ok' };
  });
  x.data.timeoutSeconds = 2;
  x.save();
  await x.run('--max-usd', '0.000160');
  assert.equal(peak, 8);
  assert.equal(x.seen.length, 8);
  assert.ok(x.pairs().every(p => p.candidate.error === 'Timed out'));
  await x.run('--max-usd', '0.000160');
  assert.equal(x.seen.length, 8);
  await x.run('--max-usd', '0.000240');
  assert.equal(x.seen.length, 12);
  assert.equal(new Set(x.seen.map(r => r.body.messages[1].content)).size, 12);
});

test('C. A process killed during a call never buys that call twice', async t => {
  let child;
  const x = await setup(t, 2, () => { child?.kill('SIGKILL'); return { text: 'ok' }; });
  x.data.shadow.workers = 1;
  x.save();
  child = spawn(process.execPath, [path.join(__dirname, 'run.js'), ...x.args], { stdio: 'ignore', env });
  const [, signal] = await once(child, 'exit');
  child = null;
  assert.equal(signal, 'SIGKILL');
  await x.run();
  assert.equal(x.seen.length, 2);
  assert.equal(new Set(x.seen.map(r => r.body.messages[1].content)).size, 2);
  assert.equal(x.pairs().length, 2);
  assert.equal(x.pairs().filter(pair => pair.candidate.error).length, 1);
});

test('D. Damage, missing definitions, attachments and unknown settings give safe line reasons', async t => {
  const rows = requests(7);
  rows[0].response.choices[0].finish_reason = 'length';
  delete rows[1].request.tools;
  rows[2].request.messages[0].content = '[REDACTED]';
  rows[3].request.messages[1].content = [{ type: 'image_url', image_url: { url: 'https://example.invalid/' } }];
  rows[4].request[privateText] = true;
  rows[5].request.messages[1].content += '[cut: 40 more characters]';
  rows[6].response.choices[0].message.tool_calls[0].function.arguments = '{';
  const input = lines(rows) + '\n{"' + privateText;
  const result = read(input);
  assert.equal(result.records.length, 0);
  assert.deepEqual(result.skipped.map(s => s.line), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(result.skipped.every(s => s.reason && !s.reason.includes(privateText)));
  const x = await setup(t, 1, () => ({ status: 400, error: privateText }));
  fs.writeFileSync(x.traces, input + '\n' + lines(requests(1)));
  await x.run();
  assert.equal(x.seen.length, 1);
  assert.ok(!x.log.join('').includes(privateText));
  assert.ok(x.log.some(line => /line 8/i.test(line)));
  assert.ok(!x.pairs()[0].candidate.error.includes(privateText));
});

test('E. A remote candidate blocks all calls before the first local request', async t => {
  const x = await setup(t, 1);
  x.data.providers.remote = { url: 'https://example.invalid/v1' };
  x.data.models.medium = { ...x.data.models.small, provider: 'remote' };
  x.args[x.args.length - 1] = 'small,medium';
  x.save();
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request'); });
  await assert.rejects(x.run(), /allow-remote/);
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(x.log.join('').includes('example.invalid'));
});

test('F. With six 88% candidates, fewer than 5% of trials approve any by check 500', () => {
  const row = { cost: 2, candidateCost: 1, critical: 0, checked: 40, passed: 40 };
  const limits = limitsFor({ minimum: 40, threshold: 0.9 }, 6);
  assert.equal(limits.alpha, 0.05 / 6);
  assert.equal(verdict(row), 'Recommend');
  assert.equal(verdict(row, limits), 'More samples needed');
  // Cache the decision for each possible count. Look after every check.
  const cache = new Map();
  let seed = 12345, wrong = 0;
  for (let trial = 0; trial < 2000; trial++) {
    let any = false;
    for (let candidate = 0; candidate < 6; candidate++) {
      let passed = 0;
      for (let checked = 1; checked <= 500; checked++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        if (seed / 4294967296 < 0.88) passed++;
        const key = checked * 501 + passed;
        if (!cache.has(key)) cache.set(key, verdict({ ...row, passed, checked }, limits));
        if (cache.get(key) === 'Recommend') any = true;
      }
    }
    if (any) wrong++;
  }
  assert.ok(wrong / 2000 < 0.05, String(wrong));
});

test('G. Dry run reports tasks and highest cost with no calls or output files', async t => {
  const x = await setup(t, 4);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request'); });
  await x.run('--dry-run');
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(fs.existsSync(x.out), false);
  assert.ok(x.log.some(line => line.includes('Lookup') && line.includes('4')));
  assert.ok(x.log.some(line => line.includes('$0.000080')));
});

test('A. Read plain gateway pairs, LiteLLM request bodies, observation lists and OTLP structured values', () => {
  const pair = JSON.parse(sampleText('pairs'));
  delete pair.request;
  assert.equal(read(lines([pair])).records.length, 0);
  pair.current = { text: 'ok', costMicros: 50 };
  assert.equal(read(lines([pair])).records.length, 1);
  const lite = JSON.parse(sampleText('litellm'));
  lite.proxy_server_request = JSON.stringify({ body: original().request, headers: { authorization: privateText } });
  delete lite.messages;
  lite.response = JSON.stringify(lite.response);
  const parsed = read(lines([lite])).records[0];
  assert.equal(parsed.request.tools.length, 1);
  assert.ok(!JSON.stringify(parsed).includes(privateText));
  const g = JSON.parse(sampleText('langfuse'));
  g.trace = { name: 'Find parcel' };
  const result = read(JSON.stringify({ data: [{ ...g, type: 'SPAN' }, g] }), { taskFrom: 'trace.name' });
  assert.equal(result.records[0].task, 'Find parcel');
  assert.equal(result.skipped.length, 1);
  const otlp = JSON.parse(sampleText('otlp'));
  const span = otlp.resourceSpans[0].scopeSpans[0].spans[0];
  const encode = v => Array.isArray(v) ? { arrayValue: { values: v.map(encode) } } : typeof v === 'object' ?
    { kvlistValue: { values: Object.entries(v).map(([key, item]) => ({ key, value: encode(item) })) } } : { stringValue: v };
  for (const attribute of span.attributes) {
    if (attribute.value.stringValue?.startsWith('[')) attribute.value = encode(JSON.parse(attribute.value.stringValue));
  }
  span.attributes.push({ key: 'gen_ai.request.stream', value: { boolValue: true } });
  assert.ok(isDeepStrictEqual(read(JSON.stringify(otlp)).records, read(sampleText('openai')).records));
});

test('B. Replay uses the recorded price or gateway rates, keeps settings and flags ungraded writing', async t => {
  const x = await setup(t, 1, () => ({ text: 'Different wording' }));
  const row = original();
  delete row.costMicros;
  delete row.request.tools;
  row.request.response_format = { type: 'text' };
  row.response.choices = [{ message: { role: 'assistant', content: privateText }, finish_reason: 'stop' }];
  row.request.user = 'a-person';
  fs.writeFileSync(x.traces, lines([row]));
  x.data.models.large = { provider: 'old', price: { input: 2, cachedInput: 1, output: 3 } };
  x.data.providers.old = { url: 'https://example.invalid', keyEnv: 'NOT_NEEDED' };
  x.save();
  await x.run();
  assert.equal(x.pairs()[0].current.costMicros, 250);
  assert.equal(x.seen[0].body.response_format.type, 'text');
  assert.ok(!x.seen[0].body.user);
  assert.ok(!JSON.stringify(x.pairs()).includes('a-person'));
  assert.ok(x.log.some(line => /differ from the recorded ones/.test(line)));
  assert.ok(!x.log.join('').includes(privateText));
});

test('C. Keep missing usage reserved, refuse changed targets and repair a torn final pair', async t => {
  const x = await setup(t, 3, () => ({ text: 'ok', usage: null }));
  await x.run('--max-usd', '0.000040');
  assert.equal(x.seen.length, 2);
  const text = fs.readFileSync(x.out, 'utf8');
  fs.writeFileSync(x.out, text.slice(0, -10));
  await x.run('--max-usd', '0.000040');
  assert.equal(x.seen.length, 2);
  assert.equal(x.pairs().length, 2);
  x.data.models.small.model = 'new';
  x.save();
  await assert.rejects(x.run(), /changed/);
  assert.equal(x.seen.length, 2);
});

test('D. Reject unsafe records and suppress credentials even if the provider echoes them', async t => {
  const x = await setup(t, 1, () => ({ text: env.INFERMIZER_PSEUDONYM_KEY }));
  const rows = requests(5);
  rows[0].request.messages[0].content = env.INFERMIZER_PSEUDONYM_KEY;
  rows[1].request.messages[0].content = '[image_url]';
  rows[2].response.choices[0].message.content = '[cut]';
  rows[3].metadata.task = env.INFERMIZER_PSEUDONYM_KEY;
  fs.writeFileSync(x.traces, lines(rows));
  await x.run();
  assert.equal(x.seen.length, 1);
  assert.ok(!JSON.stringify(x.pairs()).includes(env.INFERMIZER_PSEUDONYM_KEY));
  assert.ok(!x.log.join('').includes(env.INFERMIZER_PSEUDONYM_KEY));
});

test('E. Current model aliases cannot be contacted, even on a different provider', async t => {
  const x = await setup(t, 1);
  x.data.models.small.model = 'large';
  x.save();
  await assert.rejects(x.run(), /recorded model/);
  assert.equal(x.seen.length, 0);
});

test('G. A dry run needs no provider key and counts the larger cached rate and enforced output ceiling', async t => {
  const x = await setup(t, 1);
  x.data.providers.local.keyEnv = 'MISSING';
  x.data.models.small.price.cachedInput = 3;
  delete x.data.models.small.settings;
  x.save();
  const row = original();
  delete row.request.max_tokens;
  fs.writeFileSync(x.traces, lines([row]));
  await x.run('--dry-run');
  assert.ok(x.log.some(line => /Highest cost \$0\.00[5-9]/.test(line)));
  assert.equal(x.seen.length, 0);
});

test('B. The unmodified judge command consumes the file and needs no paid calls for exact tools', async t => {
  const x = await setup(t, 1);
  await x.run();
  const graded = x.out + '.graded.jsonl';
  assert.ok(x.log.some(line => line.includes(graded)));
  const child = spawn(process.execPath, [path.join(__dirname, '../judge/run.js'), '--pairs', x.out,
    '--out', graded, '--model', 'grader', '--url', 'http://127.0.0.1:1/v1'], { stdio: 'ignore', env });
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
  assert.equal(parsePairs(fs.readFileSync(graded, 'utf8')).length, 1);
});

test('D. A missing price, an invalid date and a cut export have separate safe reasons', () => {
  const rows = requests(3);
  delete rows[0].costMicros;
  rows[1].date = '2026-02-30';
  rows[2].response.truncated = true;
  const result = read(JSON.stringify(rows, null, 2), { requireCost: true });
  assert.equal(result.records.length, 0);
  assert.equal(new Set(result.skipped.map(s => s.reason)).size, 3);
  assert.equal(new Set(result.skipped.map(s => s.line)).size, 3);
  assert.equal(result.skipped[0].line, 2);
});

test('D. Do not silently discard generation options or replay partial tool definitions', () => {
  const rows = requests(4);
  rows[0].request.extra_body = { new_setting: true };
  delete rows[1].request.tools[0].function.parameters;
  rows[2].request.messages[0].content = '[REDACTED]';
  rows[3].request.messages[1].content = [{ type: 'text', text: privateText, unknown: true }];
  assert.equal(read(lines(rows)).records.length, 0);
});

test('F. The ranked output uses the correction even for an unfinished comparison', () => {
  const { report } = require('./run');
  const p = JSON.parse(sampleText('pairs'));
  const pairs = Array.from({ length: 40 }, (_, id) => ({ ...p, id: String(id), messages: [{ role: 'user', content: 'Question ' + word(id) }] }));
  const models = [p.candidateModel, 'a', 'b', 'c', 'd', 'e'].map(name => ({ name }));
  const summarize = list => {
    const log = [];
    report(pairs, [{ record: { task: p.task, model: p.currentModel } }], list, { threshold: 0.9, minimum: 40 }, line => log.push(line));
    return log.some(line => line.includes('Recommend'));
  };
  assert.equal(summarize(models.slice(0, 1)), true);
  assert.equal(summarize(models), false);
});

test('E. A response can reveal that a candidate is the model behind a recorded alias', async t => {
  const x = await setup(t, 1);
  const row = original();
  row.response.model = 'small';
  fs.writeFileSync(x.traces, lines([row]));
  await assert.rejects(x.run(), /recorded model/);
  assert.equal(x.seen.length, 0);
});

test('D. Keep unrelated masked headers out of requests and reject unsupported span options', () => {
  const lite = JSON.parse(sampleText('litellm'));
  lite.proxy_server_request = { body: original().request, headers: { authorization: '[REDACTED]' } };
  assert.equal(read(lines([lite])).records.length, 1);
  const otlp = JSON.parse(sampleText('otlp'));
  otlp.resourceSpans[0].scopeSpans[0].spans[0].attributes.push({ key: 'gen_ai.request.top_k', value: { intValue: '2' } });
  assert.equal(read(JSON.stringify(otlp)).records.length, 0);
});

test('a config with a webhook works without the webhook address', () => {
  const { configure } = require('../gateway/config');
  const input = { providers: { p: { url: 'http://127.0.0.1:1/v1', keyEnv: 'P_KEY' } }, models: { a: { provider: 'p', price: { input: 1, output: 1 } } }, alerts: { webhook: { urlEnv: 'HOOK' } } };
  assert.deepEqual(configure(input, {}, { requireKeys: false }).alerts, { webhook: { urlEnv: 'HOOK' } });
  assert.throws(() => configure(input, { P_KEY: 'x' }), /HOOK/);
});
