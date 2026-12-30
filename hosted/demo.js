'use strict';

// Runs the real gateway with invented models and invented requests, for the public live page.
// No key, no cost and no visitor text: visitors can only press the buttons listed in `act`.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { configure } = require('../gateway/config');
const { createGateway } = require('../gateway');
const { mockProvider } = require('../gateway/mock');
const { grade } = require('../judge/run');
const { decide } = require('../src/compare');
const { lowerBound } = require('../src/engine');
const { summarize } = require('../src/performance');

const names = ['Asha', 'Rohan', 'Meera', 'Kabir', 'Leela', 'Nikhil', 'Farah', 'Dev', 'Tara', 'Omar'];
const issues = [
  ['billing', 'My card was charged twice.'], ['access', 'My login code never arrives.'], ['bug', 'The export button does nothing.'],
  ['billing', 'The invoice misses our discount.'], ['access', 'My invitation has expired.'], ['bug', 'The screen freezes when I paste a table.'],
  ['billing', 'I still pay for a cancelled plan.'], ['access', 'I lost my security key.'], ['bug', 'The search shows deleted files.'],
  ['billing', 'The receipt shows the wrong tax.'], ['access', 'I cannot reset my password.'], ['bug', 'My drafts disappear on refresh.'],
  ['billing', 'Where is my credit note?'], ['access', 'My new account is locked.'], ['bug', 'Printing cuts off the last row.']
];
const products = ['calendar', 'help desk', 'dashboard', 'team chat', 'file store', 'planner', 'mailbox', 'address book', 'timesheet', 'wiki'];
const reasons = ['late delivery', 'duplicate order', 'damaged package', 'missing part', 'wrong size', 'wrong colour', 'faulty switch', 'missing parcel', 'warranty claim', 'cancelled booking'];
const goods = ['lamp', 'chair', 'desk', 'rug', 'shelf', 'mirror', 'stool', 'bench', 'clock', 'vase', 'fan', 'cabinet'];
const between = (low, high) => low + Math.random() * (high - low);

// Vary what happened, not just ticket numbers. Each task has its own sequence.
const tasks = {
  'Ticket routing': { slips: 0.004, make(i) {
    const [queue, problem] = issues[i % issues.length], product = products[Math.floor(i / issues.length) % products.length];
    const name = names[Math.floor(i / (products.length * issues.length)) % names.length];
    return { prompt: `Name the queue for ticket ${10000 + i} as JSON. ${name} about the ${product}: ${problem}`,
      right: JSON.stringify({ queue }), wrong: 'This ticket belongs to ' + queue + '.' };
  } },
  'Refund records': { slips: 0.3, make(i) {
    const amount = 10 + i % 90, order = 5000 + i;
    const customer = names[Math.floor(i / (goods.length * reasons.length)) % names.length];
    const note = customer + ', ' + goods[i % goods.length] + ', ' + reasons[Math.floor(i / goods.length) % reasons.length];
    return { prompt: `Extract order, amount and approval as JSON: "Order ${order}, ${note}, refund $${amount}, approved."`,
      right: JSON.stringify({ order, amount, approved: true }), wrong: JSON.stringify({ order, amount }) };
  } },
  'Customer replies': { slips: 0.01, written: true, make(i) {
    const name = names[i % names.length], amount = 10 + i % 90, order = 5000 + i;
    const item = goods[Math.floor(i / names.length) % goods.length], reason = reasons[Math.floor(i / (names.length * goods.length)) % reasons.length];
    return { prompt: `Write a short reply to ${name} about order ${order} for a ${item}. Reason: ${reason}. We refunded $${amount} today.`,
      right: `Hi ${name},\n\nWe refunded $${amount} today. Please reply to this email if the money does not arrive.`,
      small: `Hello ${name}, your refund of $${amount} went out today.`, wrong: `Hello ${name}, your refund went out today.` };
  } }
};

const limits = { incident: 3 * 60e3, route: 30 * 60e3, watching: 20e3, pairs: 200, window: 5000 };

async function createDemo({ now = Date.now, log = () => {}, warm = 120 } = {}) {
  let incident = 0, watched = 0, closed = false, copying = true;
  const waiting = new Map(), sent = new Map(), sending = new Set(), recent = [], results = new Map(Object.keys(tasks).map(task => [task, []]));

  const provider = await mockProvider(({ model, messages }) => {
    const small = model === 'demo-small', item = waiting.get(messages[0].content);
    if (small && incident > now()) return { status: 503, delay: 20 };
    const slip = small && item.slip;
    const text = slip ? item.wrong : small ? item.small ?? item.right : item.right;
    return { text, delay: small ? between(30, 90) : between(90, 260), usage: { prompt_tokens: 60 + Math.ceil(item.prompt.length / 4), completion_tokens: Math.ceil(text.length / 4) } };
  });

  // The invented judge only checks that the reply names the refunded amount.
  const ask = async messages => {
    const { request, answer_a: a, answer_b: b } = JSON.parse(messages[1].content), amount = request.match(/\$\d+/)[0];
    const score = answer => answer.includes(amount) ? 9 : 4;
    return { text: JSON.stringify({ reason: score(a) === score(b) ? 'Both replies confirm the refund.' : 'One reply leaves out the amount.', score_a: score(a), score_b: score(b), critical_a: false, critical_b: false }), input: 0, output: 0 };
  };

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'infermizer-live-'));
  const secrets = { client: randomBytes(24).toString('hex'), admin: randomBytes(24).toString('hex') };
  const config = configure({ port: 0, dataDir, providers: { sample: { url: provider.url } },
    models: { large: { provider: 'sample', model: 'demo-large', price: { input: 3, output: 15 } }, small: { provider: 'sample', model: 'demo-small', price: { input: 0.2, output: 1 } } },
    // Enough workers for the first batches, or a slow computer would drop copies.
    shadow: { sample: 1, candidates: { large: ['small'] }, workers: 24, dailyCapUsd: 1000 },
    rollout: { requests: 25, stepSeconds: 5, latencyRatio: 1.5, split: 'random' } });
  const gateway = createGateway(config, secrets, { now,
    async gradePair(pair) {
      if (!tasks[pair.task].written) return pair;
      let graded;
      await grade([pair], ask, { model: 'sample-judge', parallel: 1, save: result => { graded = result; } });
      return graded ?? pair;
    },
    onPair(pair, counted) {
      recent.push(pair);
      if (recent.length > limits.pairs) recent.shift();
      if (!counted) return;
      const list = results.get(pair.task);
      list.push(decide(pair).outcome === 'pass');
      if (list.length > limits.window) list.shift();
    } });
  const port = await gateway.listen(), base = 'http://127.0.0.1:' + port;

  async function call(url, token, body, headers = {}) {
    const response = await fetch(base + url, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
      headers: { authorization: 'Bearer ' + token, ...(body && { 'content-type': 'application/json' }), ...headers } });
    return { ok: response.ok, body: await response.json() };
  }
  const admin = (route, body) => call('/api/' + route, secrets.admin, body);
  const route = task => ({ task, current: 'large', candidate: 'small' });

  function send(task) {
    if (sending.size >= 80) return Promise.resolve();
    const work = request(task).finally(() => sending.delete(work));
    sending.add(work);
    return work;
  }
  async function request(task) {
    const i = sent.get(task) ?? 0, { make, slips } = tasks[task];
    sent.set(task, i + 1);
    const item = { task, ...make(i), slip: Math.floor((i + 1) * slips) > Math.floor(i * slips) };
    // The incident tests live traffic. Resume copies only after repair.
    config.shadow.sample = copying && incident <= now() ? 1 : 0;
    // Several requests can share a text, and then they also share the right answer.
    waiting.set(item.prompt, item);
    if (waiting.size > 2000) waiting.delete(waiting.keys().next().value);
    await call('/v1/chat/completions', secrets.client, { model: 'large', messages: [{ role: 'user', content: item.prompt }] },
      { 'x-infermizer-employee': 'Person ' + Math.ceil(Math.random() * 40), 'x-infermizer-team': 'Support', 'x-infermizer-task': task });
  }

  // Requests flow only while somebody watches. A task with a live switch gets more, so that each step is short.
  async function tick() {
    if (closed || now() - watched > limits.watching) return;
    const { body: { routes } } = await admin('status');
    for (const item of routes) if (now() - item.started > limits.route) await admin('rollback', { ...route(item.task), reason: 'The demo returns to its start after 30 minutes' });
    const active = new Set(routes.map(item => item.task));
    for (const task of Object.keys(tasks)) for (let i = 0; i < (active.has(task) ? 12 : 1); i++) send(task).catch(report);
  }
  const report = error => { if (!closed) log(error.message); };
  const timer = setInterval(() => tick().catch(report), 600);
  timer.unref();

  function trend(list, penalty) {
    const step = Math.max(1, Math.ceil(list.length / 60)), points = [];
    let passed = 0;
    list.forEach((item, i) => {
      passed += item;
      if ((i + 1) % step === 0 || i === list.length - 1) points.push([i + 1, passed / (i + 1), lowerBound(passed, i + 1, penalty)]);
    });
    return points;
  }

  async function state() {
    watched = now();
    const [{ body: status }, { body: { rollouts } }] = await Promise.all([admin('status'), admin('rollouts')]);
    const speed = new Map(summarize(recent).map(item => [item.task, item]));
    return { now: now(), requests: status.requests, failed: status.failed, fallbacks: status.fallbacks, compared: status.shadow.completed,
      spentMicros: status.budget.spentMicros, incident: Math.max(0, incident - now()),
      tasks: Object.entries(tasks).map(([task, { written = false }]) => {
        const live = status.routes.find(item => item.task === task);
        const total = status.decisions.find(item => item.task === task) ??
          { checked: 0, passed: 0, cost: 0, candidateCost: 0, status: 'More samples needed' };
        const list = total.checked ? results.get(task).slice(-total.checked) : [];
        return { task, written, ...total, bound: lowerBound(total.passed, total.checked, total.penalty), trend: trend(list, total.penalty), speed: speed.get(task) ?? null,
          route: live ? { share: live.share, state: live.state, note: live.note ?? 'Waiting for the first requests.', live: live.live } : null };
      }),
      log: rollouts.slice(-30).reverse().map(({ at, action, task, by, reason, evidence, override, share }) => ({ at, action, task, by, reason: override ?? reason ?? evidence, share })) };
  }

  async function act({ action, task }) {
    if (action === 'break') {
      if (!(await admin('status')).body.routes.length) return { ok: false, error: 'Promote a task first. Then the failure has live traffic to affect' };
      // Let the running requests and their copies finish first. They belong to the time before the failure.
      copying = false;
      await Promise.allSettled(sending);
      await gateway.settled();
      incident = now() + limits.incident;
      copying = true;
      return { ok: true };
    }
    if (action === 'repair') { incident = 0; return { ok: true }; }
    if (!Object.hasOwn(tasks, task ?? '')) return { ok: false, error: 'Unknown task' };
    const body = { promote: route(task), force: { ...route(task), override: 'A visitor skipped the evidence rule' }, rollback: { ...route(task), reason: 'A visitor took the traffic back' } }[action];
    if (!body) return { ok: false, error: 'Unknown action' };
    const result = await admin(action === 'rollback' ? 'rollback' : 'promote', body);
    return result.ok ? { ok: true } : { ok: false, error: result.body.error.message };
  }

  // The first visitor sees evidence at once.
  for (let sent = 0; sent < warm; sent += 10) await Promise.all(Object.keys(tasks).flatMap(task => Array.from({ length: 10 }, () => send(task))));
  await gateway.settled();

  return { ports: { gateway: port, provider: Number(new URL(provider.url).port) }, state, act, tick, pairs: () => recent, async close() {
    closed = true;
    clearInterval(timer);
    await gateway.close();
    provider.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  } };
}

module.exports = { createDemo, tasks };
