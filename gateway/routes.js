'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { guard } = require('../src/rollout');
const { verdict } = require('../src/engine');

class Refused extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

const workload = ({ task, current, candidate }) => JSON.stringify([task, current, candidate]);

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
}

/**
 * Live routes: each gives a candidate a share of one task's traffic on one model. Every
 * result on live traffic is judged at once. `log` must save an event before it returns.
 */
function routes({ settings, policy, cards, saved = {}, log, save, now = Date.now, random = Math.random }) {
  const active = new Map((saved.routes ?? []).map(route => [route.id, route]));
  const evidence = new Map((saved.evidence ?? []).map(item => [workload(item), item]));
  const windows = new Map(); // Live results of the current step. A restart begins the step again.
  const size = Math.max(200, settings.requests * 2);

  const find = (task, current) => [...active.values()].find(route => route.task === task && route.current === current);
  const windowOf = id => {
    if (!windows.has(id)) windows.set(id, { candidate: [], current: [] });
    return windows.get(id);
  };
  const totals = list => ({ requests: list.length, errors: list.filter(item => !item.ok).length,
    p95: percentile95(list.filter(item => item.ok).map(item => item.milliseconds)) });

  // A route saved under another configuration could point to a missing model or a wrong step.
  function check(models) {
    for (const route of [...active.values()]) {
      if (!models.has(route.current) || !models.has(route.candidate) || settings.steps[route.step] !== route.share) {
        end(route, 'The configuration changed', 'gateway');
      }
    }
  }

  function status(item, override) {
    const card = cards.get(item.task, item.current, item.candidate), supplied = evidence.get(workload(item));
    // An override accepts the evidence known at that time. Newer supplied evidence still counts.
    if (override) return supplied?.at > override ? verdict(supplied, policy) : undefined;
    if (card?.missed) return card.status;
    return supplied ? verdict(supplied, policy) : card?.status ?? 'More samples needed';
  }

  const event = (action, route, fields) => ({ at: new Date(now()).toISOString(), action, id: route.id, task: route.task,
    current: route.current, candidate: route.candidate, ...fields });
  const persist = () => save({ routes: [...active.values()], evidence: [...evidence.values()] });

  function supply(input) {
    const { task, current, candidate, cost, candidateCost, checked, passed, critical } = input;
    const numbers = [cost, candidateCost, checked, passed, critical];
    if (!numbers.every(n => Number.isSafeInteger(n) && n >= 0) || passed + critical > checked) {
      throw new Refused('Evidence needs whole numbers for cost and candidateCost (USD micros), checked, passed and critical', 400);
    }
    evidence.set(workload(input), { task, current, candidate, cost, candidateCost, checked, passed, critical, at: now() });
    persist();
    const route = find(task, current);
    if (route?.candidate === candidate) review(route);
    return { status: verdict(input, policy) };
  }

  function promote({ task, current, candidate, evidence: given, override, split = settings.split }) {
    if (find(task, current)) throw new Refused('This task and model already have an active route');
    if (given) supply({ ...given, task, current, candidate });
    const result = status({ task, current, candidate });
    const route = { id: randomUUID(), task, current, candidate, split, step: 0, share: settings.steps[0], state: 'ramping',
      started: now(), stepStarted: now(), ...(override && { override: now() }) };
    const details = { by: 'operator', evidence: result, ...(override && { override }) };
    if (result !== 'Recommend' && !override) {
      const reason = 'Not enough evidence for a switch: ' + result.toLowerCase();
      log(event('refuse', route, { ...details, reason, share: 0 }));
      throw new Refused(reason);
    }
    log(event('promote', route, { ...details, share: route.share }));
    active.set(route.id, route);
    persist();
    return route;
  }

  function end(route, reason, by) {
    // Traffic moves back first. A full disk must not keep a failing candidate live.
    const live = windowOf(route.id);
    active.delete(route.id);
    windows.delete(route.id);
    const entry = event('roll back', route, { by, reason, from: route.share, share: 0,
      live: { candidate: totals(live.candidate), current: totals(live.current) } });
    try { log(entry); } finally { persist(); }
    return entry;
  }

  function rollback({ task, current, reason = 'Requested by the operator' }) {
    const route = find(task, current);
    if (!route) throw new Refused('No active route for this task and model', 404);
    return end(route, reason, 'operator');
  }

  function review(route) {
    const live = windowOf(route.id);
    const seen = { candidate: totals(live.candidate), current: totals(live.current) };
    const result = guard({ step: route.step, ...seen, verdict: status(route, route.override) }, settings);
    route.note = result.reason;
    if (result.action === 'roll back') return void end(route, result.reason, 'guard');
    if (!['advance', 'complete'].includes(result.action) || route.state === 'complete' ||
        now() - route.stepStarted < settings.stepSeconds * 1000) return;
    const from = route.share;
    if (result.action === 'advance') {
      Object.assign(route, { step: route.step + 1, share: result.share, stepStarted: now() });
      windows.delete(route.id);
    } else route.state = 'complete';
    try { log(event(result.action, route, { by: 'guard', reason: result.reason, from, share: route.share, live: seen })); } finally { persist(); }
  }

  /** Choose a model for one request. The returned step ties the result to the right share. */
  function pick(tags, current) {
    const route = find(tags.task, current);
    if (!route) return null;
    // A sticky split keeps each person on one model, and only adds people as the share grows.
    const point = route.split === 'random' ? random()
      : createHash('sha256').update(route.id + '\n' + tags.employee).digest().readUInt32BE() / 2 ** 32;
    return { id: route.id, step: route.step, candidate: point < route.share ? route.candidate : null };
  }

  function record(choice, side, result) {
    const route = active.get(choice.id);
    if (!route || route.step !== choice.step) return; // Started before the last change.
    const list = windowOf(route.id)[side];
    list.push(result);
    if (list.length > size) list.shift();
    review(route);
  }

  return { check, pick, record, promote, rollback, supply,
    list: () => [...active.values()].map(route => ({ ...route, live: { candidate: totals(windowOf(route.id).candidate), current: totals(windowOf(route.id).current) } })) };
}

module.exports = { routes, Refused };
