'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { check, main, askHidden } = require('./check');
const { prepare } = require('./upstream');
const { configure } = require('./config');
const { mockProvider } = require('./mock');

const secret = 'sk-very-secret-value';
const tasks = Array.from({ length: 6 }, (_, i) => ({ id: 't' + i, task: 'Routing', prompt: 'Ticket ' + i, schema: { type: 'object' }, expected: { queue: i }, critical: i === 5 }));
const input = url => ({ providers: { p: { url, keyEnv: 'P_KEY' } }, models: {
  large: { provider: 'p', model: 'big', price: { input: 3, output: 15 }, settings: { max_tokens: 200 } },
  small: { provider: 'p', model: 'tiny', price: { input: 0.2, output: 1 }, settings: { max_completion_tokens: 200 } } }, shadow: { candidates: { large: ['small'] } } });
const run = (url, options) => { const lines = []; return check(input(url), tasks, { env: { P_KEY: secret }, pause: async () => {}, print: line => lines.push(line), ...options }).then(result => ({ result, text: lines.join('\n') })); };
const right = body => JSON.stringify({ queue: Number(body.messages[0].content.split(' ')[1]) });

test('compare two models through the gateway and count each side against the expected answers', async () => {
  const provider = await mockProvider(body => ({ text: body.model === 'tiny' && /[25]$/.test(body.messages[0].content) ? '{"queue":9}' : right(body) }));
  try {
    const { result } = await run(provider.url);
    assert.deepEqual([result.ok, result.sent, result.compared, result.failed, result.problems], [true, 6, 6, 0, []]);
    assert.deepEqual([result.current.right, result.candidates[0].right, result.candidates[0].wrong, result.candidates[0].criticalWrong], [6, 4, ['t2', 't5'], ['t5']]);
    // Each mock answer has 100 input and 20 output tokens. Two extra answers per model come from the first check.
    assert.equal(result.current.costMicros, 6 * 600);
    assert.equal(result.spentMicros, 8 * 600 + 8 * 40);
    assert.ok(provider.seen.every(({ headers }) => headers.authorization === 'Bearer ' + secret));
    assert.ok(!JSON.stringify(result).includes(secret) && !JSON.stringify(result).includes('Ticket'));
  } finally { provider.close(); }
});

test('several candidates are compared on the same tasks, also by language', async () => {
  const provider = await mockProvider(body => body.model === 'other' && /3$/.test(body.messages[0].content) ? { status: 429 } : ({ text: body.model === 'tiny' && /1$/.test(body.messages[0].content) ? '{}' : right(body) }));
  try {
    const config = input(provider.url);
    config.models.other = { ...config.models.small, model: 'other' };
    config.shadow.candidates.large.push('other');
    const list = tasks.map((item, i) => ({ ...item, language: i % 2 ? 'Tamil' : 'Hindi' }));
    const result = await check(config, list, { env: { P_KEY: secret }, pause: async () => {}, print() {} });
    // A rate limit says nothing about quality, so task 3 is left out for every model.
    assert.deepEqual([result.compared, result.setupErrors, result.current.right], [5, 1, 5]);
    assert.deepEqual(result.candidates.map(({ name, right: good, wrong }) => [name, good, wrong]), [['small', 4, ['t1']], ['other', 5, []]]);
    assert.deepEqual(result.candidates[0].languages, { Hindi: { right: 3, of: 3 }, Tamil: { right: 1, of: 2 } });
  } finally { provider.close(); }
});

test('tokens for thinking are shown, and reported when the config turns thinking off', async () => {
  const provider = await mockProvider(body => ({ text: right(body), usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: body.model === 'tiny' ? 15 : 0 } } }));
  try {
    const config = input(provider.url);
    config.models.small.settings.reasoning_effort = 'none';
    const result = await check(config, tasks, { env: { P_KEY: secret }, pause: async () => {}, print() {} });
    assert.deepEqual([result.ok, result.current.thinking, result.candidates[0].thinking], [true, 0, 90]);
    assert.equal(result.problems.filter(text => /^small.*still thinks \(15 tokens\)/.test(text)).length, 2);
  } finally { provider.close(); }
});

test('the total cost never passes the limit', async () => {
  const provider = await mockProvider(body => ({ text: right(body), usage: { prompt_tokens: 100, completion_tokens: 180 } }));
  try {
    const { result } = await run(provider.url, { cap: 16000 });
    assert.ok(result.stopped && result.sent < 6 && result.spentMicros <= 16000, JSON.stringify(result));
    await assert.rejects(run(provider.url, { cap: 2000 }), /could cost/);
  } finally { provider.close(); }
});

test('a refused key or an unknown model stops the test before any task is sent', async () => {
  const provider = await mockProvider(body => body.model === 'tiny' ? { status: 400, error: 'Unknown model tiny' } : { status: 403, error: 'key ' + secret });
  try {
    const { result, text } = await run(provider.url);
    assert.deepEqual([result.ok, provider.seen.length, result.spentMicros], [false, 4, 0]);
    assert.match(text, /large: Status 403, the key was refused/);
    assert.match(text, /small: Status 400\. Unknown model tiny/);
    assert.ok(!text.includes(secret));
  } finally { provider.close(); }
});

test('a missing key is asked for, and the results file holds no key', async () => {
  const provider = await mockProvider(body => ({ text: right(body) })), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-check-test-'));
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(input(provider.url)));
    fs.writeFileSync(path.join(dir, 'tasks.jsonl'), tasks.map(item => JSON.stringify(item)).join('\n'));
    const lines = [], out = path.join(dir, 'out.json'), args = [path.join(dir, 'config.json'), '--tasks', path.join(dir, 'tasks.jsonl'), '--limit', '3', '--out', out];
    await main(args, { env: {}, print: line => lines.push(line), ask: async question => { assert.match(question, /127\.0\.0\.1/); return secret; }, pause: async () => {} });
    assert.match(lines.join('\n'), /3 of 3 tasks compared/);
    assert.ok(!fs.readFileSync(out, 'utf8').includes(secret) && !lines.join('\n').includes(secret));
    await assert.rejects(main(args, { env: {}, ask: async () => secret, print() {} }), /exists already/);
  } finally { provider.close(); fs.rmSync(dir, { recursive: true }); }
});

test('a refused key is asked for again, and a failed check leaves no results file', async () => {
  const provider = await mockProvider(() => ({ status: 403 })), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-check-test-')), code = process.exitCode;
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(input(provider.url)));
    let asked = 0;
    const out = path.join(dir, 'out.json'), lines = [];
    await main([path.join(dir, 'config.json'), '--out', out], { env: {}, print: line => lines.push(line), ask: async () => 'key-' + ++asked });
    assert.equal(asked, 3);
    assert.equal(fs.existsSync(out), false);
    assert.equal(new Set(provider.seen.map(({ headers }) => headers.authorization)).size, 3);
    assert.match(lines.join('\n'), /Received 5 characters/);
  } finally { process.exitCode = code; provider.close(); fs.rmSync(dir, { recursive: true }); }
});

test('typed keys are not shown', async () => {
  const typed = Object.assign(new EventEmitter(), { isTTY: true, setRawMode() { return this; }, setEncoding() { return this; }, resume() { return this; }, pause() { return this; } });
  let shown = '';
  const key = askHidden('Key: ', { input: typed, output: { write: text => { shown += text; } } });
  typed.emit('data', 'abX');
  typed.emit('data', '\u007f\u001b[200~c\u001b[201~');
  typed.emit('data', '\r');
  assert.equal(await key, 'abc');
  assert.equal(shown, 'Key: \n');
  const stopped = askHidden('', { input: typed, output: { write() {} } });
  typed.emit('data', '\u0003');
  await assert.rejects(stopped, /Stopped/);
  await assert.rejects(askHidden('', { input: {} }), /environment variable/);
});

test('a configured length limit replaces both forms of it', () => {
  const body = { max_tokens: 9, max_completion_tokens: 9 };
  assert.deepEqual(prepare({ upstream: 'm', settings: { max_completion_tokens: 5 } }, body), { max_completion_tokens: 5, model: 'm' });
  assert.deepEqual(prepare({ upstream: 'm', settings: { max_tokens: 5 } }, body), { max_tokens: 5, model: 'm' });
  assert.deepEqual(prepare({ upstream: 'm', settings: {} }, body), { ...body, model: 'm' });
});

test('the shipped configs are valid', () => {
  for (const [name, key] of [['sarvam', 'SARVAM_API_KEY'], ['openai', 'OPENAI_API_KEY']]) {
    const { models } = configure(JSON.parse(fs.readFileSync(path.join(__dirname, 'check-' + name + '.json'), 'utf8')), { [key]: 'x' });
    assert.ok(models.size >= 2);
  }
});
