'use strict';

const { randomUUID } = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { setTimeout: wait } = require('node:timers/promises');
const { readFile, writeFile } = require('./budget');
const { label } = require('./config');
const { notice } = require('../src/retirements');

// A single look at a small sample is noisy. Check this rule at every look in the simulation.
function falling({ pairs, failed }, threshold) {
  return pairs >= 100 && failed >= 10 && failed / pairs >= 0.9 * (1 - threshold);
}

// Node's request does not follow redirects. Discard the response, including any echoed secrets.
function post(url, body, signal) {
  return new Promise(resolve => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, { method: 'POST', signal, agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, response => {
      response.destroy();
      resolve(response.statusCode >= 200 && response.statusCode < 300);
    });
    request.on('error', () => resolve(false));
    request.end(body);
  });
}

function delivery(url) {
  const queue = [], stop = new AbortController();
  let busy = false;
  async function work() {
    while (queue.length && !stop.signal.aborted) {
      const body = queue.shift();
      for (const delay of [0, 1000, 3000]) {
        if (delay) await wait(delay, null, { signal: stop.signal, ref: false }).catch(() => {});
        if (stop.signal.aborted) return;
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(10000)]);
        if (await post(url, body, signal).catch(() => false)) break;
      }
    }
    busy = false;
  }
  return {
    send(alert) {
      if (!url || stop.signal.aborted || queue.length >= 100) return;
      queue.push(JSON.stringify(alert));
      if (!busy) { busy = true; setImmediate(work); }
    },
    close() { queue.length = 0; stop.abort(); }
  };
}

const messages = {
  'rolled back': 'The gateway sent traffic back to the current model, so check the rollout log before trying again.',
  'critical failure': 'Reviewed evidence shows a critical failure, so fix the cause before clearing it.',
  'quality falling': 'Recent checks show more failures than expected, so review the latest answers.',
  'no saving': 'This switch saves no money at current costs, so check prices and consider rolling back.',
  'price ends': 'The listed price ends soon or has ended, so check the offer and update the config.',
  'model ends': 'The vendor stops or replaces this model, so test another one before the last day.',
  'model changed': 'The provider now answers with another model under this name, so its checks started again. Review its answers before you rely on it.',
  'budget used': 'The daily cap stopped paid copies, so check the budget or wait for the next UTC day.',
  'cannot write': 'The gateway could not save its files, so check disk space and folder permissions.'
};

// Never copy a route, evidence, exception or rollout explanation into an alert.
function details(kind, item) {
  if (kind === 'price ends' || kind === 'model ends') return { model: item.model, until: item.until };
  if (kind === 'model changed') return { model: item.model, from: item.from, to: item.to };
  if (kind === 'budget used') return { day: item.day, capMicros: item.capMicros };
  if (kind === 'cannot write') return {};
  return { task: item.task, current: item.current, candidate: item.candidate };
}

function record(kind, item, id, at, open) {
  const fields = details(kind, item);
  const level = ['rolled back', 'critical failure', 'cannot write', 'model changed'].includes(kind) ? 'act now' : 'look soon';
  const prefix = fields.task ? fields.task + ' (' + fields.current + ' to ' + fields.candidate + ') — '
    : kind === 'model changed' ? fields.model + ' (' + fields.from + ' to ' + fields.to + ') — '
    : fields.model ? fields.model + ' (' + (fields.until || 'already') + ') — ' : '';
  // Webhook clients can interpret task names as mentions or links.
  const text = kind === 'cannot write' && item.log
    ? 'Cannot write rollouts.jsonl. Candidate traffic is paused. Check disk space and folder permissions.'
    : prefix.replace(/[<>&@]/g, ' ') + messages[kind];
  return { id, at, kind, level, ...fields, text, open };
}

const key = (kind, item) => JSON.stringify([kind, details(kind, item)]);
const day = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value);

function valid(kind, item) {
  if (kind === 'price ends') return label(item.model) && day(item.until);
  if (kind === 'model ends') return label(item.model) && (item.until === '' || day(item.until));
  if (kind === 'model changed') return [item.model, item.from, item.to].every(name => typeof name === 'string' && name.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(name));
  if (kind === 'budget used') return day(item.day) && Number.isSafeInteger(item.capMicros);
  return kind === 'cannot write' || [item.task, item.current, item.candidate].every(label);
}

function restore(item) {
  if (!item || typeof item.kind !== 'string' || !Object.hasOwn(messages, item.kind) ||
      typeof item.id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.id) ||
      typeof item.at !== 'string' || !Number.isFinite(Date.parse(item.at)) || new Date(item.at).toISOString() !== item.at || typeof item.open !== 'boolean') return [];
  return valid(item.kind, item) ? [record(item.kind, item, item.id, item.at, item.open)] : [];
}

function alerts({ file, config, now = Date.now, failed }) {
  const sender = delivery(config.alerts?.webhook?.url);
  const saved = readFile(file, { alerts: [], broken: [] });
  const open = new Map(), history = [], broken = new Set(saved.broken);
  for (const item of saved.alerts.flatMap(restore)) {
    if (item.open) open.set(key(item.kind, item), item);
    else if (history.length < 200) history.push(item);
  }
  let dirty = broken.has('alerts.json');
  function change(kind, item, active) {
    if (!valid(kind, item)) return;
    const cause = key(kind, item), previous = open.get(cause);
    if (Boolean(previous) === active) return;
    // Batch changes from one event and save them before the delivery worker starts.
    if (!dirty) queueMicrotask(flush);
    if (active) {
      const alert = record(kind, item, randomUUID(), new Date(now()).toISOString(), true);
      open.set(cause, alert);
      sender.send(alert);
    } else {
      open.delete(cause);
      history.unshift({ ...previous, open: false });
      if (history.length > 200) history.pop();
    }
    dirty = true;
  }

  // A success on a different file does not mean the disk problem has gone away.
  function write(name, ok) {
    if (ok) {
      if (!broken.delete(name)) return;
    } else {
      if (broken.has(name)) return;
      broken.add(name);
    }
    const log = broken.has('rollouts.jsonl');
    change('cannot write', { log }, broken.size > 0);
    const alert = open.get(key('cannot write', {}));
    if (alert) alert.text = record('cannot write', { log }, alert.id, alert.at, true).text;
    dirty = true;
  }
  const list = () => [...open.values(), ...history];
  function flush() {
    // The first successful retry can itself resolve the disk alert. Save that change too.
    while (dirty) {
      try { writeFile(file, { alerts: list(), broken: [...broken] }); }
      catch {
        failed();
        write('alerts.json', false);
        return;
      }
      dirty = false;
      write('alerts.json', true);
    }
  }

  function ended({ by, task, current, candidate }) {
    const route = { task, current, candidate };
    change('quality falling', route, false);
    change('no saving', route, false);
    if (by === 'guard' || by === 'gateway') change('rolled back', route, true);
    flush();
  }

  function measured(route, saving) {
    change('no saving', route, saving !== null && saving <= 0);
  }
  function quality(route, checks) {
    change('quality falling', route, route.state === 'complete' && falling(checks, config.policy.threshold));
  }
  function budget({ day, spentMicros, capMicros }, refused = false) {
    const item = { day, capMicros };
    for (const a of open.values()) {
      if (a.kind === 'budget used' && (a.day !== day || a.capMicros !== capMicros)) change(a.kind, a, false);
    }
    if (refused || (capMicros > 0 && spentMicros >= capMicros)) change('budget used', item, true);
  }

  // Reconcile saved causes with today's config, even if no traffic arrives.
  function refresh(live, ledger, spend) {
    const through = new Date(now() + 7 * 86400000).toISOString().slice(0, 10), today = new Date(now()).toISOString().slice(0, 10);
    const ending = model => { const found = notice(config.models.get(model)?.upstream ?? '', today); return found?.urgent ? found : null; };
    for (const a of open.values()) {
      // Nothing ends this cause, so the alert closes after a week.
      if (a.kind === 'model changed' && now() - Date.parse(a.at) > 7 * 86400000) change(a.kind, a, false);
      if (a.kind === 'price ends' && (config.models.get(a.model)?.price.until !== a.until || a.until > through)) change(a.kind, a, false);
      if (a.kind === 'model ends' && ending(a.model)?.date !== a.until) change(a.kind, a, false);
      if (a.kind === 'critical failure' && !live.blocked(a)) change(a.kind, a, false);
      if (['quality falling', 'no saving'].includes(a.kind) && live.find(a.task, a.current)?.candidate !== a.candidate) change(a.kind, a, false);
    }
    for (const [model, { price }] of config.models) {
      if (price.until && price.until <= through) change('price ends', { model, until: price.until }, true);
      const found = ending(model);
      if (found) change('model ends', { model, until: found.date }, true);
    }
    for (const item of live.critical()) change('critical failure', item, true);
    for (const route of live.active()) {
      change('rolled back', route, false);
      quality(route, live.quality(route.id));
      measured(route, ledger.saving(route));
    }
    budget(spend.status());
    flush();
  }

  const modelChanged = (model, from, to) => { change('model changed', { model, from, to }, true); flush(); };

  return { list, modelChanged, count: () => open.size, refresh, ended, quality, measured, write, budget, close: sender.close };
}

module.exports = { alerts, falling };
