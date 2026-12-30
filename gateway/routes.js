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
function routes({ settings, policy, cards, saved = {}, log, save, targets, currentVersion = () => true, now = Date.now, random = Math.random, ended = () => {}, checked = () => {} }) {
  const active = new Map((saved.routes ?? []).map(route => [route.id, route]));
  let unsaved = false, configured;
  const evidence = new Map((saved.evidence ?? []).map(item => [workload(item), item]));
  cards.epochs(item => evidence.get(workload(item))?.epoch);
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const modelChanged = 'Model changed. Send new checks';
  const unlogged = [], checks = new Map();
  for (const [id, results] of saved.checks ?? []) {
    if (!active.has(id) || !Array.isArray(results)) continue;
    checks.set(id, results.slice(-200).filter(value => ['pass', 'fail', 'unscored'].includes(value)));
  }
  // Orders evidence and overrides. A clock can move back, or give two events the same time.
  let sequence = Math.max(0, ...[...evidence.values(), ...active.values()].flatMap(item => [item.sequence ?? 0, item.blocked ?? 0, item.override ?? 0]));
  // A startup reset must never outrank a block that reached only the log.
  const savedSequence = sequence;
  for (const item of evidence.values()) if (item.critical && !item.blocked) item.blocked = item.sequence = ++sequence;
  for (const item of evidence.values()) {
    // Import the current batch and the one discarded batch remembered by older files.
    item.starts ??= 0;
    item.seen ??= [];
    for (const old of [item, item.discarded]) if (old?.checked !== undefined) remember(item, old);
    if (item.targets !== targets(item.current, item.candidate) || (item.at === 0 && !item.forgotten)) {
      retire(item, modelChanged);
    }
  }
  // The two files are written separately. A late scorecard write must not undo a reset.
  for (const card of cards.save()) {
    const item = evidence.get(workload(card));
    if (item?.epoch && card.epoch !== item.epoch) cards.reset(item);
  }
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
      if (entry.sequence <= Math.min(savedSequence, item?.sequence ?? 0)) continue;
      const { task, current, candidate, since, starts, compared } = entry;
      evidence.set(key, { task, current, candidate, since, starts, compared, sequence: entry.sequence,
        seen: [...(entry.seen ?? item?.seen ?? [])], epoch: entry.sequence, through: entry.at.slice(0, 10), prices: prices(models, current, candidate),
        targets: targets(current, candidate), forgotten: 'More samples needed',
        ...(entry.action === 'critical' && { blocked: entry.sequence }) });
      cards.reset(evidence.get(key));
      unsaved = true;
    }
    // Back up blocks from older files or from a failed log write.
    for (const [key, item] of evidence) if (item.blocked && last.get(key)?.sequence !== item.blocked) logCritical(item);
    for (const route of [...active.values()]) {
      if (logged.get(route.id) === 'roll back') {
        const rollback = past.findLast(entry => entry.id === route.id && entry.action === 'roll back');
        if (rollback?.by !== 'operator') retire(route, rollback?.reason ?? 'Switch rolled back');
        active.delete(route.id);
        checks.delete(route.id);
        safely(persist);
        continue;
      }
      if (!logged.has(route.id)) end(route, 'The saved switch has no log entry', 'gateway');
      else if (!models.has(route.current) || !models.has(route.candidate) || settings.steps[route.step] !== route.share) {
        end(route, 'The configuration changed', 'gateway');
      } else if (route.targets !== targets(route.current, route.candidate)) end(route, 'A model name now points to another model', 'gateway');
      else allowed(route);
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

  function expired(item) {
    if (!item || item.forgotten || item.checked === undefined) return;
    if (!currentVersion(item.candidate, item.version)) return 'Candidate version changed. Send new checks';
    if (item.at > now()) return 'Evidence is dated in the future';
    if (!(now() - item.at < policy.evidenceDays * 86400000)) return 'Evidence expired. Send new checks';
  }

  function status(item, override = 0) {
    const supplied = evidence.get(workload(item)), reason = expired(supplied);
    if (reason) {
      retire(item, reason);
      safely(persist);
    }
    const penalty = penaltyOf(item), card = cards.get(item.task, item.current, item.candidate, penalty);
    // The end of the evidence ends the override too, so an older block applies again.
    if (supplied?.blocked && (supplied.blocked > override || supplied.epoch > override)) return 'Critical failure';
    if (supplied) checkPrices(supplied);
    const fresh = supplied?.checked !== undefined && !supplied.forgotten;
    // Only the checks already known when the operator gave the reason are covered.
    if (override && !(supplied?.epoch > override)) {
      if (card && worseSince(card, item.accepted)) return 'Below quality target';
      if (!fresh || supplied.sequence <= override) return;
    }
    if (card?.missed) {
      // Keep a proven miss visible and keep sparing copies. It can veto a switch, never support one.
      if (!supplied?.failed && !find(item.task, item.current)) {
        retire(item, 'Below quality target', true);
        safely(persist);
      }
      return 'Below quality target';
    }
    if (supplied?.failed) {
      retire(item, 'Answers got worse. Send new checks');
      safely(persist);
      return supplied.forgotten;
    }
    if ([item.current, item.candidate].some(name => configured?.get(name)?.price?.until < today())) return 'Price expired';
    if (card?.repriced || (supplied?.repriced && !card?.measured)) return 'Cost unknown';
    if (fresh) {
      const measured = card?.measured ? { cost: card.cost, candidateCost: card.candidateCost } : {};
      return verdict({ ...supplied, ...measured, penalty }, policy);
    }
    return card?.status ?? supplied?.forgotten ?? 'More samples needed';
  }

  // Counts behind a promotion decision, including supplied checks and any price measured on copies.
  function decisions() {
    const all = new Map([...cards.save(), ...evidence.values()].map(item => [workload(item), item]));
    return [...all.values()].map(({ task, current, candidate }) => {
      const place = { task, current, candidate }, result = status(place), penalty = penaltyOf(place);
      const card = cards.get(task, current, candidate, penalty), item = evidence.get(workload(place));
      const supplied = item?.checked !== undefined && !item.forgotten && !card?.missed ? item : null;
      const costs = card?.measured || card?.repriced || item?.repriced ? card : supplied ?? card;
      return { ...place, status: result, checked: supplied?.checked ?? card?.pairs ?? 0, passed: supplied?.passed ?? card?.passed ?? 0,
        cost: costs?.cost, candidateCost: costs?.candidateCost, penalty,
        ...(result === 'More samples needed' && item?.reason && { reason: item.reason }) };
    });
  }

  // Apply the same permission check on recovery, on new results and before choosing a model.
  function allowed(route) {
    const result = status(route, route.override);
    if (!result || result === 'Recommend') { delete route.paused; return true; }
    if (result === 'Cost unknown' || result === 'Price expired') {
      // Keep the quality history while new prices are measured on copies.
      route.note = result + '. Traffic stays on the current model.';
      route.paused = true;
    } else end(route, 'Quality checks no longer support the smaller model: ' + result.toLowerCase() + '.', 'guard');
    return false;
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
    const { blocked, since, starts, compared, critical, seen } = item;
    const entry = event('critical', item, { sequence: blocked, since, starts, compared, critical, seen: [...seen] });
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
    const { newest, version } = input;
    if (newest !== undefined && (typeof newest !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(newest) ||
        !Number.isFinite(Date.parse(newest)) || new Date(newest).toISOString().slice(0, 10) !== newest)) {
      throw new Refused('newest must be a date such as 2026-12-31', 400);
    }
    if (version !== undefined && (typeof version !== 'string' || !version.trim())) throw new Refused('version must name the candidate version', 400);
    if (input.digest !== undefined && (typeof input.digest !== 'string' || !/^[a-f0-9]{64}$/i.test(input.digest))) throw new Refused('digest must be a SHA-256 hex string', 400);
    const digest = input.digest?.toLowerCase();
    const item = recordFor(input);
    const stale = expired(item);
    if (stale) retire(item, stale);
    checkPrices(item);
    item.compared = Math.max(tried, item.compared ?? 1);
    const batch = { checked, passed, cost, candidateCost, critical, digest, version, newest, at: newest ? Date.parse(newest) : now() };
    const repeated = remember(item, batch);
    let refusal = expired({ ...batch, candidate });
    if (newest && newest <= item.through) refusal = 'Checks predate the last reset. Send newer checks';
    if (critical) {
      item.blocked = ++sequence;
      retire(item, 'Critical failure');
      logCritical(item);
    } else if (repeated) {
      // A repeat can take away an approval, never grant one or extend its lifetime.
      if (item.forgotten || item.checked !== checked || item.passed !== passed || item.digest !== digest) {
        refusal ??= (item.reason ?? 'Evidence already seen') + '. Send different checks';
        if (status(item) === 'Recommend' && verdict({ ...batch, penalty: penaltyOf(item) }, policy) !== 'Recommend') {
          retire(item, refusal);
        }
      }
    } else if (!refusal) {
      if (!item.forgotten && item.checked !== undefined && (passed < item.passed || checked - passed < item.checked - item.passed)) item.starts++;
      Object.assign(item, batch, { sequence: ++sequence, forgotten: undefined });
      if (checked >= policy.minimum && engine.sequence(passed, checked).high < policy.threshold) retire(item, 'Below quality target');
    }
    if (refusal && item.checked === undefined && !item.forgotten) item.forgotten = refusal;
    const route = find(task, current);
    if (route) review(route);
    safely(persist);
    return { status: item.blocked ? 'Critical failure' : refusal ?? status(item) };
  }

  function recordFor({ task, current, candidate }) {
    const key = workload({ task, current, candidate });
    if (!evidence.has(key)) evidence.set(key, { task, current, candidate, since: today(), starts: 0, seen: [],
      prices: prices(configured, current, candidate), targets: targets(current, candidate) });
    return evidence.get(key);
  }

  // Keep identities, never prompts. A digest also recognizes a report with edited totals.
  // Equal counts mean the same checks, unless a new digest and the date of the newest check say otherwise.
  function remember(item, { checked, passed, digest, newest }) {
    const counts = checked + '/' + passed;
    const repeated = digest && newest ? item.seen.includes(digest) : item.seen.includes(counts) || (digest && item.seen.includes(digest));
    for (const key of [counts, digest]) if (key && !item.seen.includes(key)) item.seen.push(key);
    return repeated;
  }

  // End both sources together. Keep the critical block, batch identities and the cost of another start.
  function retire(place, reason, failed = false) {
    const item = recordFor(place), card = cards.get(item.task, item.current, item.candidate);
    if (card) remember(item, { checked: card.pairs, passed: card.passed });
    // A failed card is still visible for diagnosis. Charge the next start when it is actually reset.
    if (!failed && (!item.forgotten || card)) item.starts = Math.max(item.starts ?? 0, card?.starts ?? 0) + 1;
    Object.assign(item, { failed, forgotten: reason, reason, through: [today(), item.through ?? ''].sort().at(-1), sequence: ++sequence, epoch: sequence,
      targets: targets(item.current, item.candidate) });
    cards.reset(item, failed);
    unsaved = true;
    return item;
  }

  /** Accept that a critical failure is solved. The old counts go too, so new evidence is needed. */
  function clear({ task, current, candidate, reason }) {
    if (typeof reason !== 'string' || !reason.trim()) throw new Refused('Give a reason', 400);
    const item = evidence.get(workload({ task, current, candidate }));
    if (!item?.blocked) throw new Refused('No critical failure for this task and these models', 404);
    const { since, compared, starts, seen } = item;
    log(event('clear', item, { by: 'operator', reason, share: 0, sequence: sequence + 1, since, starts, compared, seen: [...seen] }));
    delete item.blocked;
    delete item.critical;
    retire(item, 'More samples needed');
    const route = find(task, current);
    if (route?.candidate === candidate) allowed(route);
    safely(persist);
    return { status: status(item) };
  }

  function promote({ task, current, candidate, evidence: given, override, split = settings.split }) {
    if (override !== undefined && (typeof override !== 'string' || !override.trim())) throw new Refused('Give a reason', 400);
    const existing = find(task, current);
    const supplied = given && supply({ ...given, task, current, candidate });
    if (existing) throw new Refused('This task and model already have an active route');
    const result = supplied?.status ?? status({ task, current, candidate });
    const route = { id: randomUUID(), task, current, candidate, split, step: 0, share: settings.steps[0], state: 'ramping',
      targets: targets(current, candidate), started: now(), stepStarted: now() };
    if (override) {
      route.override = ++sequence;
      const { pairs = 0, failed = 0, missed = false } = cards.get(task, current, candidate) ?? {};
      route.accepted = { pairs, failed, missed };
    }
    const details = { by: 'operator', evidence: result, ...(override && { override }) };
    if (result !== 'Recommend' && !override) {
      const detail = result === 'More samples needed' && evidence.get(workload(route))?.reason;
      const reason = 'Not enough evidence for a switch: ' + result.toLowerCase() + (detail ? '. ' + detail : '');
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
    if (by !== 'operator') {
      const item = retire(route, reason);
      item.forgotten = 'More samples needed';
      item.reason = 'Automatic rollback. New checks needed. ' + reason;
    }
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
    if (!allowed(route)) return;
    const live = windowOf(route.id);
    const seen = { candidate: totals(live.candidate), current: totals(live.current) };
    // At the last step the old model has no traffic, so its last measured speed stays the reference.
    if (seen.current.requests >= settings.requests && seen.current.p95) route.baseline = { requests: seen.current.requests, errors: 0, p95: seen.current.p95 };
    else if (route.baseline && seen.current.requests < settings.requests) seen.current = route.baseline;
    const result = guard({ step: route.step, ...seen }, settings);
    route.note = result.reason;
    if (result.action === 'roll back') {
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
    if (route?.candidate !== pair.candidateModel) {
      status({ task: pair.task, current: pair.currentModel, candidate: pair.candidateModel });
      return;
    }
    if (route.paused || route.state !== 'complete') return review(route);
    if (!checks.has(route.id)) checks.set(route.id, []);
    const list = checks.get(route.id);
    list.push(decide(pair).outcome);
    if (list.length > 200) list.shift();
    unsaved = true; // Save this window on the next maintenance pass.
    const counts = quality(route.id), bad = counts.failed;
    if (list.length >= 20 && engine.sequence(list.length - bad, list.length).high < policy.threshold) {
      end(route, 'Answers got worse after the switch: ' + bad + ' of ' + list.length + ' checked answers fail.', 'guard');
    } else {
      review(route);
      if (active.has(route.id)) checked(route, counts);
    }
  }
  function forget(model) {
    const uses = item => item.current === model || item.candidate === model;
    const affected = new Map([...cards.save(), ...evidence.values(), ...active.values()].filter(uses).map(item => [workload(item), item]));
    for (const item of affected.values()) retire(item, modelChanged);
    for (const route of active.values()) if (uses(route)) {
      checks.delete(route.id);
      windows.delete(route.id);
      delete route.baseline;
      route.note = modelChanged;
      route.paused = true;
      if (route.override) allowed(route);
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
    if (!route || !allowed(route)) return null;
    // A sticky split keeps each person on one model, and only adds people as the share grows.
    const point = route.split === 'random' ? random()
      : createHash('sha256').update(route.id + '\n' + tags.employee).digest().readUInt32BE() / 2 ** 32;
    return { id: route.id, step: route.step, complete: route.state === 'complete', candidate: point < route.share ? route.candidate : null };
  }

  function record(choice, side, result) {
    const route = active.get(choice.id);
    if (!route || route.paused || route.step !== choice.step) return; // Started before the last change.
    const list = windowOf(route.id)[side];
    list.push(result);
    if (list.length > size) list.shift();
    review(route);
  }

  return { check, pick, status, decisions, record, compared, promote, rollback, supply, clear, forget, retry, find, quality,
    stamp: () => sequence,
    accepts: (pair, stamp) => !(evidence.get(workload({ task: pair.task, current: pair.currentModel, candidate: pair.candidateModel }))?.epoch > stamp),
    active: () => active.values(),
    critical: () => [...evidence.values()].filter(item => item.blocked),
    blocked: item => Boolean(evidence.get(workload(item))?.blocked),
    unwritten: () => [...unlogged],
    list: () => [...active.values()].map(({ targets: _, ...route }) => ({ ...route, ...(route.paused && { share: 0 }), checks: quality(route.id), live: { candidate: totals(windowOf(route.id).candidate), current: totals(windowOf(route.id).current) } })) };
}

module.exports = { routes, Refused };
