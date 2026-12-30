'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { prices } = require('./config');
const { guard } = require('../src/rollout');
const engine = require('../src/engine');
const { verdict } = engine;
const { penaltyFor } = require('./scorecards');
const { decide } = require('../src/compare');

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
 * result on live traffic is judged at once. `log` and `save` throw when they cannot write.
 * `targets` names the models behind a pair of names. Evidence about other models is discarded.
 */
function routes({ settings, policy, cards, saved = {}, log, save, targets, now = Date.now, random = Math.random, ended = () => {}, checked = () => {} }) {
  const active = new Map((saved.routes ?? []).map(route => [route.id, route]));
  let unsaved = false, configured;
  const evidence = new Map((saved.evidence ?? []).map(item => [workload(item), item]));
  for (const item of evidence.values()) {
    const target = targets(item.current, item.candidate);
    // Older files used a zero timestamp for a model change.
    if (item.targets !== target || (item.at === 0 && !item.forgotten)) {
      discard(item, 'Model changed. Send new checks');
      item.targets = target;
      unsaved = true;
    }
  }
  const unlogged = [], checks = new Map();
  for (const [id, results] of saved.checks ?? []) {
    if (!active.has(id) || !Array.isArray(results)) continue;
    checks.set(id, results.slice(-200).filter(value => ['pass', 'fail', 'unscored'].includes(value)));
  }
  // Orders evidence and overrides. A clock can move back, or give two events the same time.
  let sequence = Math.max(0, ...[...evidence.values(), ...active.values()].flatMap(item => [item.sequence ?? 0, item.blocked ?? 0, item.override ?? 0]));
  for (const item of evidence.values()) if (item.critical && !item.blocked) item.blocked = item.sequence = ++sequence;
  const windows = new Map(); // Live results of the current step. A restart begins the step again.
  const size = Math.max(200, settings.requests * 2);

  const find = (task, current) => [...active.values()].find(route => route.task === task && route.current === current);
  const windowOf = id => {
    if (!windows.has(id)) windows.set(id, { candidate: [], current: [] });
    return windows.get(id);
  };
  const totals = list => ({ requests: list.length, errors: list.filter(item => !item.ok).length,
    p95: percentile95(list.filter(item => item.ok).map(item => item.milliseconds)) });

  /**
   * Run once at the start. A route saved under another configuration could point to a missing
   * or a different model, or to a wrong step. `logged` maps a route to its last logged action:
   * a rollback that was logged but not saved must not come back to life.
   */
  function check(models, logged, past = []) {
    configured = models;
    cards.configure(models);
    for (const item of evidence.values()) checkPrices(item);
    // The log can be newer than the state, or the only copy left. Never recover a positive verdict from it.
    const last = new Map();
    for (const entry of past) {
      if (!['critical', 'clear'].includes(entry.action) || !entry.sequence) continue;
      sequence = Math.max(sequence, entry.sequence);
      const key = workload(entry);
      if (entry.sequence > (last.get(key)?.sequence ?? 0)) last.set(key, entry);
    }
    for (const [key, entry] of last) {
      const item = evidence.get(key);
      if (entry.sequence <= (item?.sequence ?? 0)) continue;
      const { task, current, candidate, since, starts, compared } = entry;
      evidence.set(key, { task, current, candidate, since, starts, compared, sequence: entry.sequence,
        targets: targets(current, candidate), forgotten: 'More samples needed',
        ...(entry.action === 'critical' && { blocked: entry.sequence }) });
      unsaved = true;
    }
    // Back up blocks from older files or from a failed log write.
    for (const [key, item] of evidence) if (item.blocked && last.get(key)?.sequence !== item.blocked) logCritical(item);
    for (const route of [...active.values()]) {
      if (logged.get(route.id) === 'roll back') { active.delete(route.id); checks.delete(route.id); safely(persist); continue; }
      if (!logged.has(route.id)) end(route, 'The saved switch has no log entry', 'gateway');
      else if (evidence.get(workload(route))?.blocked > (route.override ?? 0)) end(route, 'Critical failure', 'gateway');
      else if (!models.has(route.current) || !models.has(route.candidate) || settings.steps[route.step] !== route.share) {
        end(route, 'The configuration changed', 'gateway');
      } else if (route.targets !== targets(route.current, route.candidate)) end(route, 'A model name now points to another model', 'gateway');
    }
    // A full disk may have lost both records of a rollback. Prove that the state can be saved first.
    if (active.size && !safely(persist)) {
      for (const route of [...active.values()]) end(route, 'Cannot save the switch at startup', 'gateway');
    }
  }

  /** How much stronger the evidence must be, over all candidates from copies and from supplied evidence. */
  function penaltyOf({ task, current, candidate }) {
    const same = [...evidence.values()].filter(item => item.task === task && item.current === current);
    return penaltyFor([...cards.candidates(task, current), ...same], candidate, policy.threshold);
  }

  function worseSince(card, before) {
    // A restart may have lost the last few comparisons. Only subtract a consistent baseline.
    let { pairs = 0, failed = 0, missed = false } = before ?? {};
    if (card.failed < failed || card.pairs - card.failed < pairs - failed) return card.missed;
    pairs = card.pairs - pairs;
    failed = card.failed - failed;
    return failed > 0 && ((card.missed && !missed) ||
      (pairs >= policy.minimum && engine.sequence(pairs - failed, pairs).high < policy.threshold));
  }

  function checkPrices(item) {
    const quote = prices(configured, item.current, item.candidate);
    if (configured && item.prices !== quote) {
      item.prices = quote;
      item.repriced = true;
      unsaved = true;
    }
  }

  function status(item, override = 0) {
    const penalty = penaltyOf(item), judged = row => verdict({ ...row, penalty }, policy);
    const card = cards.get(item.task, item.current, item.candidate, penalty), supplied = evidence.get(workload(item));
    // A critical failure stays until an operator clears it. Newer good results do not undo it.
    if (supplied?.blocked > override) return 'Critical failure';
    const age = now() - supplied?.at;
    const fresh = !supplied?.forgotten && age >= 0 && age < policy.evidenceDays * 86400000;
    // Only the checks already known when the operator gave the reason are covered.
    if (override) {
      if (card && worseSince(card, item.accepted)) return 'Below quality target';
      return fresh && supplied.sequence > override ? judged(supplied) : undefined;
    }
    if (card?.missed) return card.status;
    const today = new Date(now()).toISOString().slice(0, 10);
    if ([item.current, item.candidate].some(name => configured?.get(name)?.price?.until < today)) return 'Price expired';
    if (supplied) checkPrices(supplied);
    if (card?.repriced || (supplied?.repriced && !card?.measured)) return 'Cost unknown';
    // Costs of copied requests are measured. They count for more than the costs in supplied evidence.
    if (fresh) return judged(card?.measured ? { ...supplied, cost: card.cost, candidateCost: card.candidateCost } : supplied);
    if (card) return card.status;
    if (supplied?.forgotten) return supplied.forgotten;
    if (age < 0) return 'Evidence is dated in the future';
    return supplied ? 'Evidence expired' : 'More samples needed';
  }

  const event = (action, route, fields) => ({ at: new Date(now()).toISOString(), action, id: route.id, task: route.task,
    current: route.current, candidate: route.candidate, ...fields });
  function persist(added = []) {
    unsaved = true;
    save({ routes: [...active.values(), ...added], evidence: [...evidence.values()], checks: [...checks] });
    unsaved = false;
  }
  function safely(work) { try { work(); return true; } catch { return false; } }

  function logCritical(item) {
    const { blocked, since, starts, compared, critical } = item;
    const entry = event('critical', item, { sequence: blocked, since, starts, compared, critical });
    if (!safely(() => log(entry))) unlogged.push(entry);
  }

  /** Write what a full disk refused earlier. */
  function retry() {
    while (unlogged.length && safely(() => log(unlogged[0]))) unlogged.shift();
    if (unsaved) safely(persist);
  }

  function supply(input) {
    const { task, current, candidate, cost, candidateCost, checked, passed, critical, compared: tried = 1 } = input;
    const numbers = [cost, candidateCost, checked, passed, critical];
    if (!numbers.every(n => Number.isSafeInteger(n) && n >= 0) || passed + critical > checked) {
      throw new Refused('Evidence needs whole numbers for cost and candidateCost (USD micros), checked, passed and critical', 400);
    }
    if (!(Number.isInteger(tried) && tried >= 1 && tried <= 100)) throw new Refused('compared must be the number of tested models, from 1 to 100', 400);
    const before = evidence.get(workload(input)), failed = item => item.checked - item.passed;
    if (before) checkPrices(before);
    const blocked = critical ? sequence + 1 : before?.blocked;
    const compared = Math.max(tried, before?.compared ?? 1);
    // A new receipt time or price does not turn the same checks into new evidence.
    const discarded = before?.discarded;
    if (!critical && discarded?.checked === checked && discarded.passed === passed) {
      before.compared = compared;
      safely(persist);
      return { status: blocked ? 'Critical failure' : discarded.reason + '. These counts equal the old ones, so they may be the same checks' };
    }
    const goesOn = !before || before.forgotten || (checked >= before.checked && passed >= before.passed && failed(input) >= failed(before));
    evidence.set(workload(input), { task, current, candidate, cost, candidateCost, checked, passed, critical, discarded, prices: prices(configured, current, candidate), repriced: before?.repriced, ...(compared > 1 && { compared }), at: now(),
      since: before?.since ?? new Date(now()).toISOString().slice(0, 10), starts: (before?.starts ?? 0) + (goesOn ? 0 : 1),
      targets: targets(current, candidate), sequence: ++sequence, ...(blocked && { blocked }) });
    if (critical) logCritical(evidence.get(workload(input)));
    // Bad news acts at once, even when it cannot be saved yet.
    safely(persist);
    const route = find(task, current);
    if (route?.candidate === candidate) review(route);
    return { status: status(input) };
  }

  function discard(item, reason) {
    if (!item.forgotten) item.starts = (item.starts ?? 0) + 1;
    if (item.checked !== undefined) item.discarded = { checked: item.checked, passed: item.passed, reason };
    item.forgotten = reason;
    item.at = 0;
  }

  /** Accept that a critical failure is solved. The old counts go too, so new evidence is needed. */
  function clear({ task, current, candidate, reason }) {
    if (typeof reason !== 'string' || !reason.trim()) throw new Refused('Give a reason', 400);
    const item = evidence.get(workload({ task, current, candidate }));
    if (!item?.blocked) throw new Refused('No critical failure for this task and these models', 404);
    const { since, compared, targets } = item;
    const starts = (item.starts ?? 0) + 1;
    log(event('clear', item, { by: 'operator', reason, share: 0, sequence: ++sequence, since, starts, compared }));
    evidence.set(workload(item), { task, current, candidate, since, starts, compared, targets, sequence, forgotten: 'More samples needed' });
    cards.reset(item);
    safely(persist);
    return { status: status({ task, current, candidate }) };
  }

  function promote({ task, current, candidate, evidence: given, override, split = settings.split }) {
    if (find(task, current)) throw new Refused('This task and model already have an active route');
    if (given) supply({ ...given, task, current, candidate });
    const result = status({ task, current, candidate });
    const route = { id: randomUUID(), task, current, candidate, split, step: 0, share: settings.steps[0], state: 'ramping',
      targets: targets(current, candidate), started: now(), stepStarted: now() };
    if (override) {
      route.override = ++sequence;
      const { pairs = 0, failed = 0, missed = false } = cards.get(task, current, candidate) ?? {};
      route.accepted = { pairs, failed, missed };
    }
    const details = { by: 'operator', evidence: result, ...(override && { override }) };
    if (result !== 'Recommend' && !override) {
      const reason = 'Not enough evidence for a switch: ' + result.toLowerCase();
      log(event('refuse', route, { ...details, reason, share: 0 }));
      throw new Refused(reason);
    }
    // A switch starts only after it is saved and logged.
    persist([route]);
    try { log(event('promote', route, { ...details, share: route.share })); } catch (error) { safely(persist); throw error; }
    active.set(route.id, route);
    return route;
  }

  function end(route, reason, by) {
    // Traffic moves back first. A full disk must not keep a failing candidate live.
    const live = windowOf(route.id);
    active.delete(route.id);
    windows.delete(route.id);
    checks.delete(route.id);
    const entry = event('roll back', route, { by, reason, from: route.share, share: 0,
      live: { candidate: totals(live.candidate), current: totals(live.current) } });
    if (!safely(() => log(entry))) unlogged.push(entry);
    safely(persist);
    ended(entry);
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
    // At the last step the old model has no traffic, so its last measured speed stays the reference.
    if (seen.current.requests >= settings.requests && seen.current.p95) route.baseline = { requests: seen.current.requests, errors: 0, p95: seen.current.p95 };
    else if (route.baseline && seen.current.requests < settings.requests) seen.current = route.baseline;
    const verdict = status(route, route.override);
    const result = guard({ step: route.step, ...seen, verdict }, settings);
    route.note = result.reason;
    if (result.action === 'roll back') {
      if (verdict === 'Below quality target' && route.override) invalidate(route);
      return void end(route, result.reason, 'guard');
    }
    if (!['advance', 'complete'].includes(result.action) || route.state === 'complete' ||
        now() - route.stepStarted < settings.stepSeconds * 1000) return;
    const from = route.share;
    if (result.action === 'advance') {
      Object.assign(route, { step: route.step + 1, share: result.share, stepStarted: now() });
      windows.delete(route.id);
    } else route.state = 'complete';
    const entry = event(result.action, route, { by: 'guard', reason: result.reason, from, share: route.share, live: seen });
    if (!safely(() => log(entry))) unlogged.push(entry);
    safely(persist);
  }

  /**
   * An answer pair of a completed switch. Only known failures count here: text that nobody has
   * graded says nothing yet. The newest 200 pairs decide, so a good past cannot hide a change.
   */
  function compared(pair) {
    const route = find(pair.task, pair.currentModel);
    if (route?.candidate !== pair.candidateModel) return;
    if (route.state !== 'complete') return review(route);
    if (!checks.has(route.id)) checks.set(route.id, []);
    const list = checks.get(route.id);
    list.push(decide(pair).outcome);
    if (list.length > 200) list.shift();
    unsaved = true; // Save this window on the next maintenance pass.
    const counts = quality(route.id), bad = counts.failed;
    if (list.length >= 20 && engine.sequence(list.length - bad, list.length).high < policy.threshold) {
      invalidate(route);
      end(route, 'Answers got worse after the switch: ' + bad + ' of ' + list.length + ' checked answers fail.', 'guard');
    } else {
      review(route);
      if (active.has(route.id)) checked(route, counts);
    }
  }
  function invalidate(route) {
    const item = evidence.get(workload(route));
    if (item) discard(item, 'Answers got worse. Send new checks');
    cards.reset(route);
  }

  /** The provider changed this model. Evidence about the old one no longer counts, but a critical failure still blocks. */
  function forget(model) {
    cards.forget(model);
    const uses = item => item.current === model || item.candidate === model;
    for (const item of evidence.values()) if (uses(item)) discard(item, 'Model changed. Send new checks');
    for (const route of active.values()) if (uses(route)) {
      checks.delete(route.id);
      windows.delete(route.id);
      delete route.baseline;
      delete route.override;
      delete route.accepted;
      route.note = 'Model changed. Waiting for new checks.';
    }
    safely(persist);
  }
  function quality(id) {
    const list = checks.get(id) ?? [];
    return { pairs: list.length, failed: list.filter(outcome => outcome === 'fail').length, unscored: list.filter(outcome => outcome === 'unscored').length };
  }

  /** Choose a model for one request. The returned step ties the result to the right share. */
  function pick(tags, current) {
    const route = find(tags.task, current);
    if (!route) return null;
    // A sticky split keeps each person on one model, and only adds people as the share grows.
    const point = route.split === 'random' ? random()
      : createHash('sha256').update(route.id + '\n' + tags.employee).digest().readUInt32BE() / 2 ** 32;
    return { id: route.id, step: route.step, complete: route.state === 'complete', candidate: point < route.share ? route.candidate : null };
  }

  function record(choice, side, result) {
    const route = active.get(choice.id);
    if (!route || route.step !== choice.step) return; // Started before the last change.
    const list = windowOf(route.id)[side];
    list.push(result);
    if (list.length > size) list.shift();
    review(route);
  }

  return { check, pick, record, compared, promote, rollback, supply, clear, forget, retry, find, quality,
    active: () => active.values(),
    critical: () => [...evidence.values()].filter(item => item.blocked),
    blocked: item => Boolean(evidence.get(workload(item))?.blocked),
    unwritten: () => [...unlogged],
    list: () => [...active.values()].map(({ targets: _, ...route }) => ({ ...route, checks: quality(route.id), live: { candidate: totals(windowOf(route.id).candidate), current: totals(windowOf(route.id).current) } })) };
}

module.exports = { routes, Refused };
