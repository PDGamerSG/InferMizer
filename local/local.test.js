'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { address, detect, generate, request } = require('./runtimes');
const { parseMac, parseNvidia, findSource, underLoad } = require('./power');
const { localCost, hostedCost, tokenPrice, usd } = require('./cost');
const { readTasks, correct, measure, usageRows, toCSV, price } = require('./run');
const { configure } = require('../gateway/config');

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const options = { model: 'm', prompt: 'Hi', context: 8192, maxTokens: 50 };

test('task text stays on this computer unless another one is allowed', () => {
  for (const url of ['http://127.0.0.1:11434/x', 'http://localhost:1', 'http://[::1]:1']) assert.ok(address(url));
  assert.throws(() => address('http://192.168.1.9:11434'), /--allow-remote/);
  assert.equal(address('http://192.168.1.9:11434', true), 'http://192.168.1.9:11434');
  for (const url of ['ftp://127.0.0.1', 'http://user:pass@127.0.0.1']) assert.throws(() => address(url), /plain http/);
});

test('only a valid model list counts as a runtime', async () => {
  const found = await detect(async url => {
    if (url.includes('11434')) return json({ models: [{ name: 'a' }, { name: 5 }] });
    if (url.includes('1234')) return json({ hello: 'other program' });
    throw new Error('refused');
  });
  assert.deepEqual(found.map(({ kind, models }) => [kind, models]), [['ollama', ['a']]]);
});

test('read an answer from both reply forms and notice a cut one', async () => {
  const ollama = reply => generate('ollama', 'http://x', options, { transport: async () => json(reply), now: () => 0 });
  const full = { message: { content: 'Hi' }, prompt_eval_count: 5, eval_count: 10, eval_duration: 5e8, load_duration: 2e6, done_reason: 'stop' };
  assert.deepEqual(await ollama(full), { text: 'Hi', input: 5, output: 10, milliseconds: 0, loading: 2, speed: 20, cut: false });
  assert.equal((await ollama({ ...full, done_reason: 'length' })).cut, true);
  assert.equal((await ollama({ ...full, prompt_eval_count: 8190 })).cut, true);
  await assert.rejects(ollama({ message: {} }), /Unexpected reply/);
  const other = await generate('lmstudio', 'http://x', options, { transport: async () => json({ choices: [{ message: { content: 'Hi' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 4 } }) });
  assert.deepEqual([other.text, other.input, other.output, other.speed], ['Hi', 3, 4, null]);
  assert.equal(request('ollama', options)[1].options.num_ctx, 8192);
});

test('power comes only from readings taken during the work', async () => {
  assert.deepEqual(parseMac('"AccumulatedSystemLoad"=90000,"SystemLoadAccumulatorCount"=3'), { total: 90, count: 3 });
  assert.equal(parseMac('"SystemLoad"=5'), null);
  assert.equal(parseNvidia('100.5\n50\n'), 150.5);
  assert.equal(parseNvidia('[N/A]'), null);
  // The first update still holds time before the work, so it only starts the measurement.
  const values = [[0, 10], [0, 10], [9000, 20], [9000, 20], [9400, 30], [9800, 40]].map(([total, count]) => ({ total, count }));
  let done = 0;
  assert.deepEqual(await underLoad({ counter: true, read: async () => values.shift() }, async () => { done++; }), { watts: 40, readings: 20 });
  assert.equal(done, 5);
  const restarted = [{ total: 5, count: 5 }, { total: 1, count: 1 }];
  assert.equal(await underLoad({ counter: true, read: async () => restarted.shift() }, async () => {}), null);
  let time = 0;
  const clock = { now: () => time, limit: 3, seconds: 2 }, work = async () => { time += 1000; };
  assert.equal(await underLoad({ counter: true, read: async () => ({ total: 1, count: 1 }) }, work, clock), null, 'a counter that stands still');
  time = 0;
  assert.deepEqual(await underLoad({ counter: false, read: async () => 70 }, work, clock), { watts: 70, readings: 2 });
  assert.equal(await findSource(async () => { throw new Error('missing'); }, 'linux'), null);
});

test('cost of local work', () => {
  // 100 W for 36 s is 0.001 kWh. 3,000 USD over 3 years of 2 hours a day is 7,884,000 s.
  const cost = localCost({ seconds: 36, watts: 100, kwhPrice: 0.1, hardwarePrice: 3000 });
  assert.ok(Math.abs(cost.energy - 0.0001) < 1e-12 && Math.abs(cost.hardware - 3000 / 7884000 * 36) < 1e-12);
  assert.throws(() => localCost({ seconds: 1, watts: NaN, kwhPrice: 1 }));
  assert.throws(() => localCost({ seconds: 1, watts: 1, kwhPrice: 1, busyHours: 25 }));
  assert.equal(hostedCost({ input: 1000, output: 100 }, { input: 3, output: 15 }), 0.0045);
  assert.equal(tokenPrice({ input: 900, output: 100 }, 0.001), 1);
  assert.equal(tokenPrice({ input: 0, output: 0 }, 1), null);
  assert.equal(usd(0.0000001), '0.000001');
});

test('failed, cut and wrong answers all count against the model', async () => {
  const tasks = readTasks(['a', 'b', 'c', 'd'].map(id => JSON.stringify({ id, task: 'T', prompt: id, expected: { x: 1 }, critical: id === 'd' })).join('\n'));
  const replies = { a: { text: '{"x":1}' }, b: { text: '{"x":1}', cut: true }, d: { text: 'no' } };
  const result = await measure(tasks, async ({ prompt }) => {
    if (prompt === 'c') throw new Error('down');
    return { text: 'OK', input: 10, output: 2, loading: 0, speed: 5, cut: false, ...replies[prompt] };
  });
  const [group] = result.groups;
  assert.deepEqual([group.requests, group.checked, group.passed, group.critical], [4, 4, 1, 1]);
  assert.deepEqual(result.failures.map(item => item.reason), ['cut off', 'call failed', 'wrong answer']);
  const rows = usageRows(result, { model: 'local, small', current: 'large', price: price('3,15'), watts: 50, kwhPrice: 0.1, hardwarePrice: 0, years: 3, busyHours: 2, employee: 'Local test', team: 'Evaluation', date: '2026-12-27' });
  assert.equal(toCSV(rows).parsed[0].candidate, 'local, small');
});

test('task files report the line and never its text', () => {
  assert.throws(() => readTasks('{"secret'), error => /line 1/.test(error.message) && !/secret/.test(error.message));
  assert.throws(() => readTasks('{"id":"a","task":"T","prompt":"p"}'), /expected answer/);
  assert.ok(correct(' Billing ', 'billing'));
  assert.ok(!correct('{"x":1,"y":2}', { x: 1 }));
});

test('the example files are valid', () => {
  const tasks = readTasks(fs.readFileSync(path.join(__dirname, 'tasks/ticket-routing.jsonl'), 'utf8'));
  assert.equal(tasks.length, 48);
  const { models } = configure(JSON.parse(fs.readFileSync(path.join(__dirname, 'example.json'), 'utf8')), { HOSTED_API_KEY: 'x' });
  assert.equal(models.get('local').provider.url, 'http://127.0.0.1:11434/v1');
});
