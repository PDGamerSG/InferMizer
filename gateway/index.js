'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, timingSafeEqual } = require('node:crypto');
const { load, tokens, label } = require('./config');
const { start, Failure } = require('./upstream');
const { budget, readFile, writeFile } = require('./budget');
const { scorecards } = require('./scorecards');
const { shadow } = require('./shadow');
const { routes, Refused } = require('./routes');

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
function createGateway(config, secrets, { random, now, onPair } = {}) {
  const file = name => path.join(config.dataDir, name);
  const append = (name, value) => fs.appendFileSync(file(name), JSON.stringify(value) + '\n', { mode: 0o600 });
  const timeout = config.timeoutSeconds * 1000;
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  const counts = { requests: 0, failed: 0, fallbacks: 0, writeErrors: 0 };
  const quietly = work => { try { return work(); } catch { counts.writeErrors++; } };

  const spend = budget(file('budget.json'), Math.round(config.shadow.dailyCapUsd * 1e6), now && (() => new Date(now())));
  const cards = scorecards(readFile(file('scorecards.json'), []), config.policy);
  const history = fs.existsSync(file('rollouts.jsonl'))
    ? fs.readFileSync(file('rollouts.jsonl'), 'utf8').trim().split('\n').slice(-200).flatMap(line => quietly(() => JSON.parse(line)) ?? []) : [];
  const live = routes({ settings: config.rollout, policy: config.policy, cards, saved: readFile(file('routes.json'), {}), random, now,
    save: state => writeFile(file('routes.json'), state),
    log(entry) {
      append('rollouts.jsonl', entry);
      history.push(entry);
      if (history.length > 200) history.shift();
    } });
  live.check(config.models);
  const copies = shadow({ settings: config.shadow, models: config.models, timeout, budget: spend, random, now: now && (() => new Date(now())),
    onPair(pair) {
      cards.add(pair);
      onPair?.(pair);
      quietly(() => writeFile(file('scorecards.json'), cards.save()));
      if (config.shadow.storeAnswers) quietly(() => append('pairs.jsonl', pair));
    } });

  // Returns { ok, answer } or { ok: false, error, sent }. Nothing is sent before the model has a usable reply.
  async function deliver(model, body, res, signal, hideUsage) {
    let sent = false;
    try {
      const reply = await start(model, body, { signal, timeout, hideUsage });
      for await (const piece of reply.output()) {
        if (!sent) {
          res.writeHead(200, { 'content-type': reply.type, 'cache-control': 'no-store', 'x-infermizer-model': encodeURIComponent(model.name) });
          sent = true;
        }
        if (!res.write(piece)) await once(res, 'drain', { signal });
      }
      res.end();
      return { ok: true, sent, answer: reply.result() };
    } catch (error) {
      return { ok: false, sent, error: error instanceof Failure ? error : new Failure('Stopped') };
    }
  }

  async function chat(req, res) {
    const tags = readTags(req.headers);
    const body = await readJSON(req, maxChat);
    const model = typeof body.model === 'string' && config.models.get(body.model);
    if (!model) throw new Refused('Unknown model', 404);
    if (!Array.isArray(body.messages) || !body.messages.length) throw new Refused('Add at least one message', 400);
    counts.requests++;

    const gone = new AbortController();
    res.once('close', () => { if (!res.writableFinished) gone.abort(); });
    const choice = tags && live.pick(tags, model.name);
    const observe = (side, result) => { if (choice) quietly(() => live.record(choice, side, result)); };
    let candidateFailed = false;
    if (choice?.candidate) {
      const result = await deliver(config.models.get(choice.candidate), body, res, gone.signal, false);
      if (gone.signal.aborted) return;
      if (result.ok) return observe('candidate', { ok: true, milliseconds: result.answer.milliseconds });
      if (result.sent) {
        counts.failed++;
        observe('candidate', { ok: false });
        return res.destroy(); // A cut answer must not look complete.
      }
      counts.fallbacks++;
      candidateFailed = true;
    }

    const sampled = tags && !choice?.candidate && req.headers['x-infermizer-shadow']?.trim().toLowerCase() !== 'off' && copies.sample(model.name, body);
    // Token counts of a stream arrive only on request. Ask for them, and hide the extra event from the user.
    const addUsage = sampled && body.stream === true && !body.stream_options?.include_usage && model.provider.streamUsage;
    const request = addUsage ? { ...body, stream_options: { ...body.stream_options, include_usage: true } } : body;
    const result = await deliver(model, request, res, gone.signal, addUsage);
    if (gone.signal.aborted) return;
    if (result.ok) {
      // The candidate is blamed only when the current model could answer the same request.
      if (candidateFailed) observe('candidate', { ok: false });
      observe('current', { ok: true, milliseconds: result.answer.milliseconds });
      if (sampled) copies.enqueue({ tags, body, model: model.name, answer: result.answer });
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
      if (url === '/api/status') return send(res, 200, { ...counts, shadow: copies.status(), budget: spend.status(), routes: live.list() });
      if (url === '/api/scorecards') return send(res, 200, { scorecards: cards.list() });
      if (url === '/api/rollouts') return send(res, 200, { rollouts: history });
    }
    const actions = { '/api/promote': live.promote, '/api/rollback': live.rollback, '/api/evidence': live.supply };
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
    send(res, 200, actions[url](body));
  }

  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address()?.port;
      // A web page cannot reach the gateway: it sends an Origin header, a foreign Host, or has no token.
      if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) || req.headers.origin !== undefined) throw new Refused('Local programs only', 403);
      const url = req.url.split('?')[0], isAdmin = url.startsWith('/api/');
      if (!isAdmin && (url !== '/v1/chat/completions' || req.method !== 'POST')) throw new Refused('Unsupported route', 404);
      if (!matches(req.headers.authorization, isAdmin ? secrets.admin : secrets.client)) throw new Refused('Invalid gateway token', 401);
      await (isAdmin ? admin(req, res, url) : chat(req, res));
    } catch (error) {
      if (error instanceof Refused) fail(res, error.status, error.message, error.status === 413 ? { connection: 'close' } : {});
      else fail(res, 500, 'Gateway error');
    }
  });
  return { server, settled: copies.settled,
    async listen() { server.listen(config.port, '127.0.0.1'); await once(server, 'listening'); return server.address().port; },
    async close() { copies.stop(); server.close(); server.closeAllConnections(); await copies.settled(); } };
}

if (require.main === module) {
  (async () => {
    const gateway = createGateway(load(process.argv[2] ?? 'local-data/gateway.json'), tokens());
    console.error('InferMizer gateway listening on http://127.0.0.1:' + await gateway.listen() + '/v1');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => gateway.close());
  })().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { createGateway };
