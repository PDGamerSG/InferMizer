'use strict';

// A small, capped test of two real models through the gateway, before any application uses it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { parseArgs } = require('node:util');
const { configure } = require('./config');
const { createGateway } = require('./index');
const { start, prepare } = require('./upstream');
const { readTasks, correct } = require('../local/run');

const help = `Usage: node gateway/check.js CONFIG [options]

Sends a few labelled tasks through the gateway to the first model in shadow.candidates and to its
candidates. Asks for the provider key if its environment variable is not set. The key is not saved.

  --tasks FILE      Labelled tasks (default: 48 invented support tickets)
  --limit N         Tasks to send (default 48)
  --max-usd N       Highest total cost (default 0.25)
  --per-minute N    Tasks per minute (default 40)
  --out FILE        New file for the results, without keys, prompts or answers
`;

const usd = micros => micros === null ? 'unknown' : '$' + (micros / 1e6).toFixed(4);
const middle = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] : null;
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Read a key without showing it. It stays in the memory of this program. */
function askHidden(question, { input = process.stdin, output = process.stderr } = {}) {
  if (!input.isTTY) return Promise.reject(new Error('Set the key as an environment variable, or run this in a terminal'));
  return new Promise((resolve, reject) => {
    output.write(question);
    input.setRawMode(true).setEncoding('utf8').resume();
    let key = '';
    const end = result => { input.setRawMode(false).pause(); input.off('data', read); output.write('\n'); result(); };
    const read = text => {
      // Some terminals put these markers around pasted text.
      for (const letter of text.replace(/\u001b\[20[01]~/g, '')) {
        if (letter === '\r' || letter === '\n') return end(() => resolve(key.trim()));
        if (letter === '\u0003') return end(() => reject(new Error('Stopped')));
        if (letter === '\u007f' || letter === '\b') key = key.slice(0, -1);
        else if (letter > ' ') key += letter;
      }
    };
    input.on('data', read);
  });
}

// The highest likely cost of one call. One token is at least one byte.
function highest(model, body) {
  const sent = prepare(model, body), output = Math.max(sent.max_completion_tokens ?? 0, sent.max_tokens ?? 0) || 4096;
  return Math.ceil(Buffer.byteLength(JSON.stringify(sent)) * model.price.input + output * model.price.output);
}

const request = item => ({ messages: [{ role: 'user', content: item.prompt }],
  ...(item.schema && { response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: item.schema } } }) });

/** Try one whole and one streamed answer. Returns the problems in the provider's own words. */
async function probe(model, item, timeout, pay) {
  const problems = [];
  for (const stream of [false, true]) {
    const body = { ...request(item), ...(stream && { stream: true, stream_options: { include_usage: true } }) }, name = model.name + (stream ? ', streamed' : '');
    const most = highest(model, body);
    let paid = most;
    try {
      const reply = await start(model, body, { signal: new AbortController().signal, timeout, needed: true });
      for await (const _ of reply.output()) { /* Read to the end. */ }
      const result = reply.result();
      paid = result.costMicros ?? most;
      if (!result.text.trim()) problems.push(name + ': the answer is empty. A model that reasons may need a higher token limit');
      if (result.thinking && [null, 'none'].includes(model.settings.reasoning_effort)) problems.push(name + ': the model still thinks (' + result.thinking + ' tokens), although the config turns that off');
      if (result.input === null) problems.push(name + ': no token counts, so the cost is unknown');
    } catch (error) {
      if (/^Status /.test(error.reason)) paid = 0;
      const hint = { 'Status 401': 'the key was refused', 'Status 403': 'the key was refused or has no access', 'Status 402': 'the account has no credit', 'Status 429': 'too many requests or no credit' }[error.reason];
      let words = '';
      try { words = JSON.parse(error.body).error?.message ?? ''; } catch { /* No explanation. */ }
      problems.push(name + ': ' + (error.reason ?? 'call failed') + (hint ? ', ' + hint : '') + (words ? '. ' + String(words).replace(/\s+/g, ' ').slice(0, 300) : ''));
    }
    pay(paid);
  }
  return problems;
}

async function check(input, tasks, { env = process.env, cap = 250000, perMinute = 40, print = console.log, pause = wait } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-check-'));
  let gateway;
  try {
    const [[current, names] = [undefined, []]] = Object.entries(input.shadow?.candidates ?? {});
    if (!Array.isArray(names) || !names.length) throw new Error('The config needs a candidate in shadow.candidates');
    const settings = copies => configure({ ...input, port: 0, dataDir, rollout: {}, shadow: { sample: 1, candidates: { [current]: names }, workers: Math.min(8, 2 * names.length), queue: 1000, dailyCapUsd: copies / 1e6 } }, env);
    // The gateway enforces the share for copies, and this program enforces the rest.
    const known = settings(0).models, copies = Math.min(cap / 2, names.reduce((sum, name) => sum + tasks.reduce((most, item) => most + highest(known.get(name), request(item)), 0), 0)), live = cap - copies;
    const config = settings(copies), models = [current, ...names].map(name => config.models.get(name)), pairs = new Map(names.map(name => [name, new Map()]));
    let spent = 0;
    const pay = micros => { spent += micros; };

    print('Checking each model with one whole and one streamed answer.');
    const first = models.reduce((sum, model) => sum + 2 * highest(model, { ...request(tasks[0]), stream: true, stream_options: { include_usage: true } }), 0);
    if (first > live) throw new Error('The first check alone could cost ' + usd(first) + '. Raise --max-usd or lower the token limit in the config');
    const problems = (await Promise.all(models.map(model => probe(model, tasks[0], config.timeoutSeconds * 1000, pay)))).flat();
    for (const problem of problems) print('  Problem: ' + problem);
    // Without a whole answer from every model the comparison would be incomplete.
    if (models.some(model => problems.some(text => text.startsWith(model.name + ':') && !/token counts|still thinks/.test(text)))) return { ok: false, problems, spentMicros: spent };
    if (!problems.length) print('  All models work.');

    const secrets = { client: randomBytes(24).toString('hex'), admin: randomBytes(24).toString('hex') };
    gateway = createGateway(config, secrets, { onPair: pair => pairs.get(pair.candidateModel).set(pair.messages.at(-1).content, pair) });
    const base = 'http://127.0.0.1:' + await gateway.listen();
    const headers = { 'content-type': 'application/json', authorization: 'Bearer ' + secrets.client, 'x-infermizer-employee': 'Provider check', 'x-infermizer-team': 'Evaluation' };
    let sent = 0, failed = 0, stopped = false;
    print('Sending ' + tasks.length + ' tasks through the gateway.');
    for (const item of tasks) {
      const body = { model: current, ...request(item) }, most = highest(models[0], body);
      if (spent + most > live) { stopped = true; break; }
      const began = performance.now();
      const response = await fetch(base + '/v1/chat/completions', { method: 'POST', headers: { ...headers, 'x-infermizer-task': encodeURIComponent(item.task) }, body: JSON.stringify(body) });
      const reply = await response.json().catch(() => null);
      sent++;
      if (!response.ok) failed++;
      // The exact cost comes with the pair. Until then the cost counts from the token numbers here.
      const usage = reply?.usage, price = models[0].price;
      spent += !response.ok ? 0 : usage ? Math.ceil(usage.prompt_tokens * price.input + usage.completion_tokens * price.output) : most;
      await pause(Math.max(0, 60000 / perMinute - (performance.now() - began)));
    }
    await gateway.settled();
    const { shadow, budget } = await (await fetch(base + '/api/status', { headers: { authorization: 'Bearer ' + secrets.admin } })).json();
    const { scorecards } = await (await fetch(base + '/api/scorecards', { headers: { authorization: 'Bearer ' + secrets.admin } })).json();

    // Every model is judged on the same tasks, so a copy that is missing for one leaves the task out for all.
    const compared = tasks.filter(item => names.every(name => pairs.get(name).has(item.prompt)));
    const side = (key, model) => {
      const answers = compared.map(item => ({ item, answer: pairs.get(key === 'current' ? names[0] : model.name).get(item.prompt)[key] })), wrong = answers.filter(({ item, answer }) => answer.error || !correct(answer.text, item.expected));
      const known = answers.every(({ answer }) => answer.costMicros !== null), sum = field => answers.reduce((total, { answer }) => total + (answer[field] ?? 0), 0);
      const languages = {};
      for (const { item } of answers) if (item.language) (languages[item.language] ??= { right: 0, of: 0 }).of++;
      for (const { item } of answers) if (item.language && !wrong.some(bad => bad.item === item)) languages[item.language].right++;
      return { name: model.name, model: model.upstream, right: answers.length - wrong.length, languages, failedCalls: answers.filter(({ answer }) => answer.error).length, wrong: wrong.map(({ item }) => item.id), criticalWrong: wrong.filter(({ item }) => item.critical).map(({ item }) => item.id),
        medianMs: middle(answers.map(({ answer }) => answer.milliseconds).filter(Number.isFinite)), input: sum('input'), output: sum('output'), thinking: sum('thinking'), costMicros: known ? sum('costMicros') : null };
    };
    return { ok: true, problems, tasks: tasks.length, sent, failed, compared: compared.length, stopped, overBudget: shadow.overBudget, setupErrors: shadow.setupErrors, problem: shadow.problem ?? null,
      current: side('current', models[0]), candidates: models.slice(1).map(model => side('candidate', model)), gateway: scorecards.map(({ task, candidate, pairs: checked, passed, failed: bad, unscored, status }) => ({ task, candidate, checked, passed, failed: bad, unscored, status })),
      spentMicros: spent + budget.spentMicros };
  } finally {
    await gateway?.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

function report(result, print) {
  if (!result.ok) return print('Stopped before the test. Highest possible cost so far: ' + usd(result.spentMicros) + '.');
  print('\n' + result.compared + ' of ' + result.tasks + ' tasks compared. ' + result.failed + ' requests failed.' + (result.stopped || result.overBudget ? ' The cost limit ended the test early.' : ''));
  if (result.setupErrors) print('Check the setup: ' + result.setupErrors + ' copies were refused, last ' + result.problem + '.');
  for (const side of [result.current, ...result.candidates]) {
    print((side === result.current ? 'Current' : 'Candidate') + ' ' + side.name + ' (' + side.model + '): ' + side.right + ' of ' + result.compared + ' right, ' + side.criticalWrong.length + ' critical mistakes, ' + side.failedCalls + ' failed calls, median ' + (side.medianMs === null ? 'unknown' : Math.round(side.medianMs) + ' ms') +
      ', ' + side.input + ' input and ' + side.output + ' output tokens' + (side.thinking ? ' (' + side.thinking + ' for thinking)' : '') + ', ' + usd(side.costMicros));
    if (side.wrong.length) print('  Wrong: ' + side.wrong.join(', '));
    const weak = Object.entries(side.languages).filter(([, { right, of }]) => right < of);
    if (weak.length) print('  By language: ' + weak.map(([language, { right, of }]) => language + ' ' + right + ' of ' + of).join(', ') + '. All others right');
  }
  for (const card of result.gateway) print('Gateway, ' + card.task + ' on ' + card.candidate + ': ' + card.passed + ' of ' + card.checked + ' answers agree, ' + card.unscored + ' not graded. ' + card.status + '.');
  print('Total cost, calculated from the prices in the config: at most ' + usd(result.spentMicros) + '.');
}

async function main(args, { env = process.env, print = console.log, ask = askHidden, pause } = {}) {
  const string = { type: 'string' };
  const { values, positionals: [file] } = parseArgs({ args, allowPositionals: true, options: { help: { type: 'boolean' }, tasks: string, limit: string, 'max-usd': string, 'per-minute': string, out: string } });
  if (values.help || !file) return print(help);
  const number = (name, fallback, least, most) => {
    const value = values[name] === undefined ? fallback : Number(values[name]);
    if (!(value >= least && value <= most)) throw new Error('--' + name + ' must be from ' + least + ' to ' + most);
    return value;
  };
  const limit = Math.floor(number('limit', 48, 1, 1000)), cap = Math.round(number('max-usd', 0.25, 0.001, 20) * 1e6), perMinute = number('per-minute', 40, 1, 600);
  if (values.out && fs.existsSync(values.out)) throw new Error('The results file exists already. Choose another name');
  let input;
  try { input = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('The config file is missing or is not JSON'); }
  const tasks = readTasks(fs.readFileSync(values.tasks ?? path.join(__dirname, '../local/tasks/ticket-routing.jsonl'), 'utf8')).slice(0, limit);
  const keys = { ...env }, asked = Object.entries(input.providers ?? {}).filter(([, { keyEnv }]) => keyEnv && !env[keyEnv]);
  async function askKeys() {
    for (const [name, { keyEnv, url }] of asked) {
      keys[keyEnv] = await ask('Key for ' + name + ' (sent only to ' + new URL(url).hostname + ', not shown): ');
      if (!keys[keyEnv]) throw new Error('No key was given');
      if (/[^\x21-\x7e]/.test(keys[keyEnv])) throw new Error('The key has characters that no key can have. Copy it again');
      print('Received ' + keys[keyEnv].length + ' characters.');
    }
  }
  await askKeys();
  print('Up to ' + usd(cap) + ' for ' + tasks.length + ' tasks.');
  const run = () => check(input, tasks, { env: keys, cap, perMinute, print, pause });
  let result = await run();
  for (let tries = 1; tries < 3 && asked.length && !result.ok && result.problems.every(text => /Status 40[13]/.test(text)); tries++) {
    print('The provider refused this key. Check that it is complete, active and from the right account. Press Ctrl-C to stop.');
    await askKeys();
    result = await run();
  }
  report(result, print);
  if (values.out && result.ok) {
    fs.writeFileSync(values.out, JSON.stringify({ date: new Date().toISOString(), ...result }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    print('Results: ' + values.out);
  }
  if (!result.ok || !result.compared) process.exitCode = 1;
}

if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { check, main, askHidden };
