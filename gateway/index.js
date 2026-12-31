'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, timingSafeEqual } = require('node:crypto');
const { load, tokens, label, prices } = require('./config');
const { start, Failure, empty } = require('./upstream');
const { budget, readFile, writeFile, journal, forget, lock } = require('./budget');
const { alerts } = require('./alerts');
const { costs } = require('./costs');
const { scorecards } = require('./scorecards');
const { shadow, attachments } = require('./shadow');
const { routes, Refused } = require('./routes');
const { workload, readLog, imported, apply, oneName } = require('./log');
const { versions } = require('./versions');

const maxChat = 4 * 1024 * 1024, maxAdmin = 64 * 1024;

function send(res, status, value, headers = {}) {
  if (res.destroyed || res.headersSent) return;
  const body = Buffer.isBuffer(value) ? value : JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
}
const fail = (res, status, message, headers) => send(res, status, { error: { message } }, headers);

const digest = text => createHash('sha256').update(text).digest();
const matches = (header, token) => timingSafeEqual(digest(header || ''), digest('Bearer ' + token));

async function readJSON(req, limit) {
  if (req.headers['content-encoding'] || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new Refused('Expected uncompressed JSON', 415);
  }
  const parts = [];
  let size = 0;
  // Keep the connection open on an early exit, so that the error reply can be sent.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size <= limit) parts.push(chunk);
    // Read a somewhat too large request to its end, or the client may lose the reply. Never read without a limit.
    else if (size > limit * 8) break;
  }
  if (size > limit) throw new Refused('Request too large', 413);
  let value;
  try { value = JSON.parse(Buffer.concat(parts)); } catch { throw new Refused('Invalid JSON', 400); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Refused('Expected a JSON object', 400);
  return value;
}

// Labels can be percent-encoded, because HTTP headers cannot carry every script.
function readTags(headers) {
  const names = ['employee', 'team', 'task'], values = names.map(name => headers['x-infermizer-' + name]);
  if (values.every(value => value === undefined)) return null;
  return Object.fromEntries(names.map((name, i) => {
    let value;
    try { value = decodeURIComponent(values[i] ?? ''); } catch { /* Reported below. */ }
    if (!label(value)) throw new Refused('Set x-infermizer-' + name + ' to a label of 1 to 80 characters', 400);
    return [name, value];
  }));
}

// `onPair` receives every compared pair, for a program that runs the gateway inside itself.
function createGateway(config, secrets, options) {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const unlock = lock(config.dataDir);
  try {
    const { close, ...gateway } = build(config, secrets, options);
    return { ...gateway, async close() { try { await close(); } finally { unlock(); } } };
  } catch (error) { unlock(); throw error; }
}

function build(config, secrets, { random, now, onPair, gradePair } = {}) {
  const file = name => path.join(config.dataDir, name);
  const timeout = config.timeoutSeconds * 1000;
  const counts = { requests: 0, failed: 0, fallbacks: 0, writeErrors: 0 };
  let closing = false; // Stopping the gateway also cuts requests. That is no sign of a slow model.
  const failed = () => { counts.writeErrors++; };
  const notices = alerts({ file: file('alerts.json'), config, now, failed });
  function track(name, work) {
    try { work(); } catch (error) { failed(); notices.write(name, false); throw error; }
    notices.write(name, true);
  }
  const quietly = work => { try { return work(); } catch { /* A failed write was counted by track. */ } };
  const today = () => new Date(now?.() ?? Date.now()).toISOString().slice(0, 10);
  const rolloutFile = file('rollouts.jsonl'), book = readLog(rolloutFile), changed = new Set();
  const addPair = journal(file('pairs.jsonl')), addEvent = journal(rolloutFile, fs.existsSync(rolloutFile), book.needsNewline, true);
  const log = entry => track('rollouts.jsonl', () => { addEvent({ n: book.lines + 1, ...(!book.sealed && { before: book.unnumbered }), ...entry }); book.lines++; book.sealed = true; });
  const clock = () => new Date(now?.() ?? Date.now()).toISOString();
  const previousCards = readFile(file('scorecards.json'), []);
  const previous = readFile(file('costs.json'), []), storedVersions = readFile(file('versions.json'), []);
  const storedBudget = readFile(file('budget.json'), null);
  if (!book.modern) {
    if (storedBudget?.event || [...previous, ...previousCards, ...storedVersions].some(item => item.event)) {
      throw new Error('Missing rollouts.jsonl for these counters. Restore the log before starting.');
    }
    const saved = readFile(file('routes.json'), null);
    if (saved || book.legacy.size || previousCards.length) {
      const evidence = imported(book, saved ?? {});
      for (const card of previousCards) {
        const item = evidence.find(item => workload(item) === workload(card));
        const { task, current, candidate, since, starts = 0 } = card;
        const old = item ?? { task, current, candidate, since, seen: [], forgotten: 'Old scorecard. Send new checks' };
        old.starts = Math.max(old.starts ?? 0, starts + 1);
        if (card.all) old.seen.push(card.all.pairs + '/' + card.all.passed);
        if (!item) evidence.push(old);
      }
      oneName(evidence); // Before anything is written.
      const entry = { action: 'import', format: 1, at: clock(), evidence };
      log(entry);
      apply(book, entry);
    }
  }
  oneName([...book.evidence.values(), ...book.active.values(), ...[...book.statements.values()].flatMap(all => [...all.values()])]); // Before prices or versions write a line.
  const served = versions([...book.versions.values()], config.models, (name, from, to) => {
    live.forget(name);
    ledger.forget(name);
    changed.add('costs.json');
    if (from) notices.modelChanged(name, from, to);
  }, record => live.commit({ action: 'version', at: clock(), ...record }, true));
  if (JSON.stringify(served.save()) !== JSON.stringify(storedVersions)) changed.add('versions.json');
  const { targets } = served;
  const spend = budget(file('budget.json'), Math.round(config.shadow.dailyCapUsd * 1e6), now && (() => new Date(now())), {
    latest: book.budget ?? storedBudget, report: notices.budget,
    write(name, value) {
      live.commit({ action: 'budget', at: clock(), value });
      track('budget.json', () => writeFile(name, value));
    } });
  const valid = previousCards.filter(card => card.event && book.evidence.get(workload(card))?.copy === card.event);
  if (valid.length !== previousCards.length) changed.add('scorecards.json');
  const cards = scorecards(valid, config.policy, targets, () => changed.add('scorecards.json'), (place, totals, facts) => live.copy(place, totals, facts));
  const relevant = previous.filter(row => row.event && book.costs.get(workload({ task: row.task, current: row.asked, candidate: row.served }))?.event === row.event);
  const ledger = costs(relevant, targets, (asked, served) => prices(config.models, asked, served),
    ({ task, asked: current, served: candidate }, event) => live.commit({ action: 'cost', at: clock(), task, current, candidate, event }));
  if (ledger.save().length !== previous.length) changed.add('costs.json');
  const live = routes({ settings: config.rollout, policy: config.policy, cards, journal: book, targets, random, now, log,
    currentVersion: served.current, ended: notices.ended, checked: notices.quality });
  // A later restore of an old file cannot bring back a price or a missing row.
  const kept = new Set(ledger.save().map(row => row.event));
  for (const { task, current, candidate, event } of book.costs.values()) if (!kept.has(event)) {
    live.commit({ action: 'cost', at: clock(), task, current, candidate, reason: 'Cost missing or model or price changed' }, true);
  }
  live.check(config.models);

  // Counters are saved once per second. A write that fails is tried again the next time.
  if (book.budget && book.budget.event !== storedBudget?.event) changed.add('budget.json');
  const writers = { 'budget.json': () => book.budget, 'scorecards.json': cards.save, 'costs.json': ledger.save, 'versions.json': served.save };
  const note = (name, version) => { if (served.note(name, version)) changed.add('versions.json'); };
  let swept = '';
  function maintain() {
    live.retry();
    for (const name of changed) quietly(() => { track(name, () => writeFile(file(name), writers[name]())); changed.delete(name); });
    if (config.shadow.retentionDays && swept !== today()) {
      swept = today();
      quietly(() => track('retention', () => forget(file('pairs.jsonl'), new Date(Date.parse(swept) - config.shadow.retentionDays * 86400000).toISOString().slice(0, 10))));
    }
    notices.refresh(live, ledger, spend);
  }
  maintain();
  const timer = setInterval(maintain, 1000);
  timer.unref();
  const copies = shadow({ settings: config.shadow, recheck: config.rollout.recheck, hopeless: cards.hopeless, models: config.models, timeout, budget: spend, random, now: now && (() => new Date(now())),
    async onPair(pair, called, stamp) {
      if (!live.accepts(pair, stamp)) return;
      note(called, pair[called === pair.candidateModel ? 'candidate' : 'current'].version);
      // One half can be older than a change of its model. Such a pair compares nothing that exists.
      if (!served.current(pair.currentModel, pair.current.version) || !served.current(pair.candidateModel, pair.candidate.version)) return;
      if (gradePair) {
        const grading = live.stamp(), version = () => [pair.currentModel, pair.candidateModel].map(name => book.versions.get(name)?.event).join('\n');
        const identity = version();
        pair = await gradePair(pair);
        if (!pair.review?.critical && (!live.accepts(pair, grading) || identity !== version())) return;
      }
      const counted = !pair.review?.critical && cards.add(pair);
      changed.add('scorecards.json');
      quietly(() => live.compared(pair));
      onPair?.(pair, counted);
      if (config.shadow.storeAnswers) quietly(() => track('pairs.jsonl', () => addPair(pair)));
    } });

  // Returns { ok, answer } or { ok: false, error, sent }. Nothing is sent before the model has a usable reply.
  async function deliver(model, body, res, signal, hideUsage, needed) {
    let sent = false;
    try {
      const reply = await start(model, body, { signal, timeout, hideUsage, needed });
      for await (const piece of reply.output()) {
        if (!sent) {
          res.writeHead(200, { 'content-type': reply.type, 'cache-control': 'no-store', 'x-infermizer-model': encodeURIComponent(model.name) });
          sent = true;
        }
        if (!res.write(piece)) await once(res, 'drain', { signal });
      }
      res.end();
      const answer = reply.result();
      note(model.name, answer.version);
      return { ok: true, sent, answer };
    } catch (error) {
      return { ok: false, sent, error: error instanceof Failure ? error : new Failure('Stopped') };
    }
  }

  async function chat(req, res) {
    const tags = readTags(req.headers);
    if (tags) tags.task = live.named(tags.task);
    const body = await readJSON(req, maxChat);
    const model = typeof body.model === 'string' && config.models.get(body.model);
    if (!model) throw new Refused('Unknown model', 404);
    if (!Array.isArray(body.messages) || !body.messages.length) throw new Refused('Add at least one message', 400);
    counts.requests++;

    const gone = new AbortController();
    res.once('close', () => { if (!res.writableFinished) gone.abort(); });
    const wantsCopy = tags && req.headers['x-infermizer-shadow']?.trim().toLowerCase() !== 'off';
    // Text comparisons cannot justify moving private requests, attachments or multiple choices.
    const choice = wantsCopy && (body.n ?? 1) === 1 && !attachments(body.messages) && live.pick(tags, model.name);
    const stamp = live.stamp();
    const observe = (side, result) => { if (choice && !closing) quietly(() => live.record(choice, side, result)); };
    // Token counts of a stream arrive only on request. Ask for them, and hide the extra event from the user.
    const ask = (target, needed) => {
      const addUsage = tags && body.stream === true && !body.stream_options?.include_usage && target.provider.streamUsage;
      return deliver(target, addUsage ? { ...body, stream_options: { ...body.stream_options, include_usage: true } } : body, res, gone.signal, addUsage, needed);
    };
    const pay = (served, { costMicros }) => {
      if (!tags) return;
      quietly(() => ledger.add({ task: tags.task, asked: model.name, served, costMicros, date: today() }));
      changed.add('costs.json');
      const route = choice && live.find(tags.task, model.name);
      if (route) notices.measured(route, ledger.saving(route));
    };
    let blame = '';
    if (choice?.candidate) {
      const result = await ask(config.models.get(choice.candidate), true);
      // Leaving before the first word is a sign of a slow answer. It counts for both models alike.
      if (gone.signal.aborted) return result.sent ? undefined : observe('candidate', { ok: false });
      if (result.ok) {
        pay(choice.candidate, result.answer);
        observe('candidate', { ok: !empty(result.answer), milliseconds: result.answer.milliseconds });
        if (choice.complete && wantsCopy && copies.sampleBack(body)) copies.enqueue({ tags, body, stamp, model: model.name, candidate: choice.candidate, answer: result.answer });
        return;
      }
      // A refused call is free. Any other failure may still be charged.
      if (tags && !result.error.reason?.startsWith('Status ')) {
        quietly(() => ledger.lost({ task: tags.task, asked: model.name, served: choice.candidate, date: today() }));
        changed.add('costs.json');
      }
      if (result.sent) {
        counts.failed++;
        observe('candidate', { ok: false });
        return res.destroy(); // A cut answer must not look complete.
      }
      counts.fallbacks++;
      // A client can cause these with a bad request, so they prove nothing about the model.
      if (![400, 413, 422].includes(result.error.status)) blame = result.error.reason;
    }

    const sampled = wantsCopy && !choice?.candidate && copies.sample(model.name, body);
    const result = await ask(model);
    if (gone.signal.aborted) return result.sent || choice?.candidate ? undefined : observe('current', { ok: false });
    if (result.ok) {
      pay(model.name, result.answer);
      // The candidate is blamed only when the current model could answer the same request.
      if (blame && !(blame === 'Empty answer' && empty(result.answer))) observe('candidate', { ok: false });
      observe('current', { ok: true, milliseconds: result.answer.milliseconds });
      if (sampled) copies.enqueue({ tags, body, stamp, model: model.name, answer: result.answer });
      return;
    }
    counts.failed++;
    const { error } = result;
    if (![400, 404, 413, 422].includes(error.status)) observe('current', { ok: false });
    if (result.sent) return res.destroy();
    const headers = error.retryAfter ? { 'retry-after': error.retryAfter } : {};
    if (error.body?.length) send(res, error.status, error.body, headers);
    else fail(res, error.status, error.reason, headers);
  }

  async function admin(req, res, url) {
    if (req.method === 'GET') {
      const decisions = url === '/api/status' && live.decisions();
      if (url === '/api/status' || url === '/api/alerts') notices.refresh(live, ledger, spend);
      if (url === '/api/alerts') return send(res, 200, { alerts: notices.list() });
      if (url === '/api/status') return send(res, 200, { ...counts, logWritable: live.writable(), openAlerts: notices.count(), shadow: copies.status(), budget: spend.status(), decisions, routes: live.list(), lastBack: book.history.findLast(entry => entry.action === 'roll back'), costs: ledger.list() });
      if (url === '/api/scorecards') {
        live.decisions();
        return send(res, 200, { scorecards: cards.list() });
      }
      if (url === '/api/rollouts') return send(res, 200, { rollouts: book.history });
    }
    const actions = { '/api/promote': live.promote, '/api/rollback': live.rollback, '/api/evidence': live.supply, '/api/statement': live.state, '/api/clear': live.clear };
    if (req.method !== 'POST' || !Object.hasOwn(actions, url)) throw new Refused('Unsupported route', 404);
    const body = await readJSON(req, maxAdmin);
    const { task, current, candidate, override, split, reason } = body;
    if (!label(task) || !config.models.has(current)) throw new Refused('Give a task and a configured current model', 400);
    if (url !== '/api/rollback' && (!config.models.has(candidate) || candidate === current)) throw new Refused('Give a different, configured candidate model', 400);
    for (const text of [override, reason]) {
      if (text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > 500)) throw new Refused('A reason needs 1 to 500 characters', 400);
    }
    if (split !== undefined && !['sticky', 'random'].includes(split)) throw new Refused('Split must be sticky or random', 400);
    if (body.evidence !== undefined && (!body.evidence || typeof body.evidence !== 'object')) throw new Refused('Evidence must be an object', 400);
    // A refused promotion may still have supplied critical evidence.
    try { send(res, 200, actions[url](body)); } finally { notices.refresh(live, ledger, spend); }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address()?.port;
      // A web page cannot reach the gateway: it sends an Origin header, a foreign Host, or has no token.
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) || req.headers.origin !== undefined) throw new Refused('Local programs only', 403);
      const url = req.url.split('?')[0], isAdmin = url.startsWith('/api/'), isList = url === '/v1/models' && req.method === 'GET';
      if (!isAdmin && !isList && (url !== '/v1/chat/completions' || req.method !== 'POST')) throw new Refused('Unsupported route', 404);
      if (!matches(req.headers.authorization, isAdmin ? secrets.admin : secrets.client)) throw new Refused('Invalid gateway token', 401);
      if (isList) return send(res, 200, { object: 'list', data: [...config.models.keys()].map(id => ({ id, object: 'model', owned_by: 'infermizer' })) });
      await (isAdmin ? admin(req, res, url) : chat(req, res));
    } catch (error) {
      if (error instanceof Refused) fail(res, error.status, error.message, error.status === 413 ? { connection: 'close' } : {});
      else fail(res, 500, 'Gateway error');
    }
  });
  return { server, settled: copies.settled,
    async listen() { server.listen(config.port, '127.0.0.1'); await once(server, 'listening'); return server.address().port; },
    async close() { closing = true; notices.close(); copies.stop(); server.close(); server.closeAllConnections(); await copies.settled(); clearInterval(timer); maintain(); } };
}

if (require.main === module) {
  (async () => {
    const gateway = createGateway(load(process.argv[2] ?? 'local-data/gateway.json'), tokens());
    console.error('InferMizer gateway listening on http://127.0.0.1:' + await gateway.listen() + '/v1');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => gateway.close());
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { createGateway };
