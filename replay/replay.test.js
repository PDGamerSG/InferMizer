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

const sampleText = name => fs.readFileSync(path.join(__dirname, 'samples', name + (name === 'otlp' ? '.json' : '.jsonl')), 'utf8');
const original = () => JSON.parse(sampleText('openai'));
const env = { INFERMIZER_PSEUDONYM_KEY: 'x'.repeat(32), INFERMIZER_TENANT: 'acme' };
const privateText = 'PRIVATE-CONTENT-703';
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n');
function requests(n) {
  return Array.from({ length: n }, (_, i) => {
    const row = original();
    row.request.messages[1].content = privateText + i;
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
    await new Promise(resolve => setTimeout(resolve, 40));
    active--;
    return { text: 'ok', delay: 500 };
  });
  x.data.timeoutSeconds = 0.25;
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
