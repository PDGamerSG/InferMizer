'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { prices } = require('./config');
const { guard } = require('../src/rollout');
const engine = require('../src/engine');
const { verdict } = engine;
const { penaltyFor, outcomeOf } = require('./scorecards');

class Refused extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}

const { mark, check: wellFormed, state, apply, workload, imported, fold, oneName } = require('./log');

const sameTask = (a, b) => a.current === b.current && a.candidate === b.candidate && fold(a.task) === fold(b.task);

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)];
}

// The running maps are a projection of the log. Embedded callers may also request a snapshot.
function routes({ settings, policy, cards, saved = {}, journal = state(), log, save, targets, currentVersion = () => true,
  now = Date.now, random = Math.random, ended = () => {}, checked = () => {} }) {
  const { active, evidence, checks, windows, statements, halted } = journal;
  const today = () => new Date(now()).toISOString().slice(0, 10);
  const modelChanged = 'Model changed. Send new checks';
  const unlogged = [];
  let configured, broken = false;
  cards.observe(item => evidence.get(workload(item))?.epoch, expire, now, penaltyOf);
  for (const item of saved.evidence ?? []) {
    item.seen ??= [];
    item.starts ??= 0;
    for (const old of [item, item.discarded]) if (old?.checked !== undefined) remember(item, old);
    if (item.critical && !item.blocked) item.blocked = 1;
    journal.sequence = Math.max(journal.sequence, item.sequence ?? 0, item.blocked ?? 0);
    evidence.set(workload(item), item);
  }
  for (const route of saved.routes ?? []) active.set(route.id, route);
  for (const [id, list] of saved.checks ?? []) checks.set(id, list);
  const size = Math.max(200, settings.requests * 2);

  const find = (task, current) => [...active.values()].find(route => route.task === task && route.current === current);
  // Each task has one name here, the first one in the log or else in a request. Requests, reports and commands use it,
  // so no spelling has checks, a hold or a switch of its own. The name is fixed at once: a second request can arrive
  // before the first one has written anything.
  const known = new Map();
  let counted = '';
  function named(task) {
    if (typeof task !== 'string') return task;
    const size = evidence.size + '/' + active.size + '/' + statements.size, said = [...statements.values()].flatMap(all => [...all.values()]);
    if (counted !== size) {
      counted = size;
      for (const item of [...evidence.values(), ...active.values(), ...said]) if (item.task && !known.has(fold(item.task))) known.set(fold(item.task), item.task);
    }
    if (!known.has(fold(task))) known.set(fold(task), task);
    return known.get(fold(task));
  }
  const naming = work => input => work(input && typeof input === 'object' ? { ...input, task: named(input.task) } : input);
  const windowOf = id => {
    if (!windows.has(id)) windows.set(id, { candidate: [], current: [] });
    return windows.get(id);
  };
  const totals = list => ({ requests: list.length, errors: list.filter(item => !item.ok).length,
    p95: percentile95(list.filter(item => item.ok).map(item => item.milliseconds)) });

  const event = (action, route, fields) => ({ at: new Date(now()).toISOString(), action, id: route.id, task: route.task,
    current: route.current, candidate: route.candidate, ...fields });
  const snapshot = () => save?.({ routes: [...active.values()], evidence: [...evidence.values()], checks: [...checks] });

  function retry() {
    try {
      while (unlogged.length) { log(unlogged[0]); unlogged.shift(); }
      if (broken) log({ ...event('resume', {}), format: 1 });
      broken = false;
    } catch { broken = true; }
    return !broken;
  }

  // Only a stop or a block may take effect before its record is durable.
  function commit(entry, stop = false) {
    entry.format = 1;
    wellFormed(entry);
    if (stop) apply(journal, entry);
    try {
      if (broken && !retry()) throw new Error();
      log(entry);
    } catch {
      broken = true;
      if (!stop) throw new Refused('Cannot write rollouts.jsonl. Candidate traffic is paused.', 500);
      unlogged.push(entry);
    }
    if (!stop) apply(journal, entry);
    if (!broken) snapshot();
  }

  // Use the same log reader for embedded gateways that supply past entries in memory.
  function check(models, _logged, past = []) {
    configured = models;
    if (past.some(entry => entry.format)) {
      evidence.clear();
      active.clear();
      checks.clear();
      for (const entry of past) apply(journal, entry);
    } else if (past.length || saved.evidence?.some(item => item.blocked)) {
      for (const entry of past) apply(journal, entry);
      const old = imported(journal, saved);
      oneName(old); // Before anything is written.
      commit(event('import', {}, { evidence: old }), true);
    }
    oneName([...evidence.values(), ...active.values()]);
    cards.configure(models);
    for (const item of evidence.values()) {
      const card = cards.raw(item);
      if (item.targets !== targets(item.current, item.candidate)) retire(item, item.forgotten && !item.targets ? item.forgotten : modelChanged);
      else if (item.copy && item.copy !== card?.event && !cards.recover(item, journal.copies.get(workload(item)))) retire(item, 'Missing or older scorecard. Send new checks');
      else {
        const card = cards.raw(item); // Perhaps just recovered.
        if (card && item.epoch !== card.epoch) cards.reset(item);
        checkPrices(item);
      }
    }
    if (active.size) {
      try { commit(event('resume', {})); } catch { /* Leave all traffic on the current models. */ }
    }
    for (const route of [...active.values()]) {
      if (!models.has(route.current) || !models.has(route.candidate) || settings.steps[route.step] !== route.share) {
        end(route, 'The configuration changed', 'gateway');
      } else if (route.targets !== targets(route.current, route.candidate)) end(route, 'A model name now points to another model', 'gateway');
      else if (!retry()) end(route, 'Cannot write the rollout log', 'gateway');
      else review(route);
    }
  }

  for (const item of evidence.values()) if (item.at === 0 && !item.forgotten) retire(item, modelChanged);

  /** How much stronger the evidence must be, over all candidates from copies and from supplied evidence. */
  function penaltyOf({ task, current, candidate }) {
    const item = evidence.get(workload({ task, current, candidate }));
    const route = find(task, current);
    // A live switch keeps the bar that it passed. A candidate that comes later cannot raise it.
    // It lasts as long as the evidence behind it. After an expiry, new checks are a new start.
    if (route?.candidate === candidate && route.penalty && !(item?.epoch > (route.since ?? 0))) return route.penalty;
    return penaltyNow(item ?? { task, current, candidate, since: today() });
  }

  function penaltyNow(item) {
    const { task, current, candidate } = item;
    const same = [...evidence.values()].filter(other => other.task === task && other.current === current && other.candidate !== candidate);
    return penaltyFor([...cards.candidates(task, current), ...same, item], candidate, policy.threshold);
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
      const card = cards.raw(item), copy = item.copy && randomUUID();
      update('price', { ...item, copy, prices: quote, priceDay: today(), repriced: true }, { reason: 'Price changed' }, true); // It only restricts, so it acts first.
      if (card && copy) card.event = copy;
    }
  }

  // A clock is set back by small steps all the time. A larger step pauses, and never ends evidence.
  const future = 'Evidence is dated in the future', ahead = at => at > now() + 600000;
  function expired(item) {
    if (!item || item.forgotten || item.checked === undefined) return;
    if (!currentVersion(item.candidate, item.version)) return 'Candidate version changed. Send new checks';
    if (ahead(item.at)) return future;
    if (!(now() - item.at < policy.evidenceDays * 86400000)) return 'Evidence expired. Send new checks';
  }

  function expire(place) {
    const item = evidence.get(workload(place)), card = cards.raw(place);
    const reason = expired(item) || (card?.all.pairs && expired({ checked: card.all.pairs, at: card.newest }));
    if (reason && reason !== future) retire(recordFor(place), reason, false, reason.startsWith('Candidate version') ? 'reset' : 'expire');
  }

  // Rollbacks, expiry, prices, versions and counts end evidence. None of them touches a statement.
  const stopped = 'Stopped by a statement';
  const standing = (item, override = 0) => [...statements.get(workload(item))?.values() ?? []].filter(one => one.says === 'no' && one.sequence > override).sort((a, b) => a.made < b.made ? 1 : -1)[0];
  const writers = ['First decision', 'judge', 'scorer'];
  /** `made` is the time of the export. A yes only takes back a no of the same kind of writer. It never starts anything. */
  function say(input) {
    const { task, current, candidate, writer, says, serious = false } = input, reason = typeof input.reason === 'string' ? input.reason.trim() : undefined;
    let { made } = input;
    if (!writers.includes(writer)) throw new Refused('writer must be one of ' + writers.join(', '), 400);
    if (!['yes', 'no'].includes(says)) throw new Refused('says must be yes or no', 400);
    if (says === 'no' && !(reason && reason.length <= 500)) throw new Refused('A no needs a reason of 1 to 500 characters', 400);
    if (typeof serious !== 'boolean' || serious && says === 'yes') throw new Refused('Only a no can be serious', 400);
    if (typeof made !== 'string' || !Number.isFinite(Date.parse(made)) || new Date(made).toISOString() !== made) throw new Refused('made must be a time such as 2026-12-31T10:00:00.000Z', 400);
    if (Date.parse(made) > now() + 600000) {
      if (says === 'yes') throw new Refused('The time of this yes is in the future. Check the clock of the computer that exported it', 400);
      made = new Date(now()).toISOString();
    }
    const place = { task, current, candidate }, old = statements.get(workload(place))?.get(writer), own = { made, reason: says === 'no' ? reason : undefined, serious }, no = says === 'no';
    // What a person lifted stays lifted. Any other no of that writer counts, whenever it was exported.
    const lifted = no && old?.cleared.includes(mark(own)), first = !old || old.says === 'none' || no && old.says === 'lifted';
    const older = Boolean(lifted || !first && (made < old.made || made === old.made && (!no || old.says === 'no' && !(serious && !old.serious))));
    // A serious mistake uses the block that only a person can lift, whatever was said later. Sent again it is no news.
    if (serious && !lifted && !old?.heard.includes(mark(own))) block(recordFor(place), { statement: { writer, reason, made }, critical: 1 });
    if (!older) commit(event('statement', place, { by: writer, writer, says, ...(no && { reason, serious }), made, sequence: journal.sequence + 1 }), no);
    for (const route of [...active.values()]) if (sameTask(route, place)) review(route);
    return { status: status(place), ...(older && { older }), ...(broken && { saved: false }) };
  }

  const blocksOf = item => [...evidence.values()].filter(other => other.blocked && sameTask(other, item));
  /** A statement is asked last. The evidence is worked through as if there was none, so a statement can only add a stop. */
  function status(item, override = 0) {
    settle(item);
    const result = judged(item, override);
    return result !== 'Critical failure' && standing(item, override) ? stopped : result;
  }
  // A running switch ends when its evidence turns bad, and new checks are needed. The same holds for one that was stopped.
  const waiting = () => ['Cost unknown', 'Price expired', future];
  function settle(item) {
    const place = { task: item.task, current: item.current, candidate: item.candidate }, own = halted.get(workload(place));
    if (!own) return;
    const result = judged(place, own.override);
    if (!result || result === 'Recommend' || waiting().includes(result) || !halted.has(workload(place))) return;
    halted.delete(workload(place));
    retire(recordFor(place), 'Quality checks no longer support the smaller model: ' + result.toLowerCase() + '.', false, 'reset', { halted: true });
  }
  function judged(item, override = 0) {
    expire(item);
    let supplied = evidence.get(workload(item));
    const penalty = penaltyOf(item), card = cards.get(item.task, item.current, item.candidate, penalty);
    if (supplied) { checkPrices(supplied); supplied = evidence.get(workload(item)); }
    // A block applies again when the switch that covered it ends.
    if (blocksOf(item).some(other => other.blocked > override || other.cancelled > override)) return 'Critical failure';
    const fresh = supplied?.checked !== undefined && !supplied.forgotten;
    // Only the checks already known when the operator gave the reason are covered.
    if (override && !(supplied?.cancelled > override)) {
      if (card && worseSince(card, item.accepted)) return 'Below quality target';
      if (!fresh || supplied.sequence <= override) return;
      if (supplied.hold) return 'On hold';
      // Bad news needs no minimum number of checks.
      if (engine.sequence(supplied.passed, supplied.checked).high < policy.threshold) return 'Below quality target';
      if (verdict(supplied, policy) === 'No savings') return 'No savings';
      return;
    }
    if (card?.missed) {
      // Keep a proven miss visible and keep sparing copies. It can veto a switch, never support one.
      if (!supplied?.failed && find(item.task, item.current)?.candidate !== item.candidate) {
        retire(item, 'Below quality target', true);
      }
      return 'Below quality target';
    }
    if (supplied?.failed) {
      return retire(item, 'Answers got worse. Send new checks').forgotten;
    }
    if (fresh && supplied.hold) return 'On hold';
    if (fresh ? ahead(supplied.at) : card && ahead(cards.raw(item).newest)) return future;
    if ([item.current, item.candidate].some(name => configured?.get(name)?.price?.until < today())) return 'Price expired';
    if (!card?.measured && (supplied?.repriced || (card?.repriced && !(fresh && supplied.priceDay < supplied.newest)))) return 'Cost unknown';
    if (fresh) {
      const measured = card?.measured ? { cost: card.cost, candidateCost: card.candidateCost } : {};
      return verdict({ ...supplied, ...measured, penalty }, policy);
    }
    return card?.status ?? supplied?.forgotten ?? 'More samples needed';
  }

  // Counts behind a promotion decision, including supplied checks and any price measured on copies.
  function decisions() {
    for (const route of active.values()) allowed(route);
    const said = [...statements.values()].map(all => [...all.values()][0]);
    const all = new Map([...said, ...cards.save(), ...evidence.values()].map(item => [workload(item), item]));
    return [...all.values()].map(({ task, current, candidate }) => {
      const place = { task, current, candidate }, result = status(place), penalty = penaltyOf(place);
      const card = cards.get(task, current, candidate, penalty), item = evidence.get(workload(place));
      const supplied = item?.checked !== undefined && !item.forgotten && !card?.missed ? item : null;
      const costs = card?.measured || item?.repriced ? card : supplied ?? card;
      return { ...place, status: result, checked: supplied?.checked ?? card?.pairs ?? 0, passed: supplied?.passed ?? card?.passed ?? 0,
        cost: costs?.cost, candidateCost: costs?.candidateCost, penalty,
        ...(standing(place) && { statement: (({ writer, reason, made }) => ({ writer, reason, made }))(standing(place)) }),
        ...(item?.hold && { hold: item.hold, reason: item.hold }),
        ...(result === 'More samples needed' && item?.forgotten && item.reason && { reason: item.reason }) };
    });
  }

  // Apply the same permission check on recovery, on new results and before choosing a model.
  function allowed(route) {
    const result = judged(route, route.override), no = standing(route, route.override);
    if (result && result !== 'Recommend' && !waiting().includes(result)) end(route, 'Quality checks no longer support the smaller model: ' + result.toLowerCase() + '.', 'guard');
    else if (no) end(route, no.writer + ': ' + no.reason, 'statement');
    else if (!result || result === 'Recommend') { delete route.paused; return true; }
    else {
      // Keep the quality history while new prices are measured on copies.
      route.note = result + '. Traffic stays on the current model.';
      route.paused = true;
    }
    return false;
  }

  function update(action, next, fields = {}, stop = false) {
    const { seen, ...item } = next, previous = evidence.get(workload(item));
    // Charge the field of candidates when this pair supplies new evidence.
    if (action === 'copy' || action === 'evidence' || item.compared !== previous?.compared) item.penalty = penaltyNow(item);
    const remember = seen.slice(previous?.seen.length ?? 0);
    commit(event(action, item, { ...fields, item, ...(remember.length && { remember }) }), stop);
    return evidence.get(workload(item));
  }

  function copy(place, totals, facts) {
    const item = recordFor(place);
    const copy = randomUUID();
    try { update('copy', { ...item, copy, totals }, { facts }); }
    catch (error) {
      // A lost pass costs one check. A lost failure would hide bad news.
      if (facts?.outcome === 'fail') retire(item, 'Cannot log a failed comparison. Send new checks');
      throw error;
    }
    return copy;
  }

  /**
   * The last reset on or before today, and the day after which checks can approve again. After an automatic way back or a
   * proven failure, a report must show that every check is newer. One new check would otherwise bring all old ones back.
   */
  function resetOf(item) {
    const through = journal.resets.get(workload(item))?.findLast(day => day <= today());
    // Logs from before this rule name only the reason. If the clock was ahead at the way back, only checks from today on count.
    const last = item.ended ?? (/^(Automatic rollback|Below quality target|Answers got worse|Evidence already seen)/.test(item.reason) ? through : undefined);
    if (!(last > today())) return { through, ended: last };
    return { through, ended: through === today() ? through : new Date(now() - 86400000).toISOString().slice(0, 10) };
  }

  function supply(input) {
    const { task, current, candidate, cost, candidateCost, checked, passed, critical, compared: tried = 1 } = input;
    const numbers = [cost, candidateCost, checked, passed, critical];
    if (!numbers.every(n => Number.isSafeInteger(n) && n >= 0) || passed + critical > checked) {
      throw new Refused('Evidence needs whole numbers for cost and candidateCost (USD micros), checked, passed and critical', 400);
    }
    if (!(Number.isInteger(tried) && tried >= 1 && tried <= 100)) throw new Refused('compared must be the number of tested models, from 1 to 100', 400);
    const { newest, oldest, version, hold } = input;
    if (hold !== undefined && (typeof hold !== 'string' || !hold.trim() || hold.length > 200)) throw new Refused('hold needs 1 to 200 characters', 400);
    if (newest !== undefined && (typeof newest !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(newest) ||
        !Number.isFinite(Date.parse(newest)) || new Date(newest).toISOString().slice(0, 10) !== newest)) {
      throw new Refused('newest must be a date such as 2026-12-31', 400);
    }
    if (oldest !== undefined && (typeof oldest !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(oldest) || !Number.isFinite(Date.parse(oldest)) ||
        new Date(oldest).toISOString().slice(0, 10) !== oldest || !(oldest <= newest))) {
      throw new Refused('oldest must be a date such as 2026-12-31, not after newest', 400);
    }
    if (version !== undefined && (typeof version !== 'string' || !version.trim())) throw new Refused('version must name the candidate version', 400);
    if (input.digest !== undefined && (typeof input.digest !== 'string' || !/^[a-f0-9]{64}$/i.test(input.digest))) throw new Refused('digest must be a SHA-256 hex string', 400);
    const digest = input.digest?.toLowerCase();
    expire(input);
    checkPrices(recordFor(input));
    let item = recordFor(input);
    const batch = { checked, passed, cost, candidateCost, critical, digest, version, newest, hold, at: newest ? Date.parse(newest) : now() };
    let refusal = expired({ ...batch, candidate });
    const { through, ended } = resetOf(item);
    const good = checked >= policy.minimum && engine.sequence(passed, checked).low >= policy.threshold;
    const after = newest && newest <= through ? through : ended && good && !(oldest > ended) ? ended : undefined;
    if (after) refusal = 'Checks predate the last reset. Send only checks from after ' + after + ', with the date of the oldest one';
    const repeated = !refusal && remember(item, batch);
    if (!refusal) item.compared = Math.max(tried, item.compared ?? 1);
    if (critical) {
      item.hold = hold;
      item = block(item, { report: batch, critical });
    } else if (refusal) {
      if (item.checked === undefined && !item.forgotten) item.forgotten = refusal;
      update('decline', item, { report: batch, reason: refusal });
    } else if (repeated) {
      // Repeats may strengthen a restriction, never refresh or grant permission.
      const same = !item.forgotten && item.checked === checked && item.passed === passed && item.digest === digest;
      if (!same) refusal = (item.reason ?? 'Evidence already seen') + '. Send different checks';
      if (hold && !item.hold) { item.hold = hold; item.sequence = journal.sequence + 1; }
      const fields = { report: batch, reason: refusal ?? 'Evidence already seen' };
      if (!same && judged(item) === 'Recommend' && (hold || verdict({ ...batch, penalty: penaltyOf(item) }, policy) !== 'Recommend')) {
        item = retire(item, refusal, false, 'repeat', fields);
      } else item = update('repeat', item, fields);
    } else {
      if (!item.forgotten && item.checked !== undefined && (passed < item.passed || checked - passed < item.checked - item.passed)) item.starts++;
      Object.assign(item, batch, { sequence: journal.sequence + 1, forgotten: undefined });
      if (item.priceDay) item.repriced = !(item.priceDay < newest);
      if (checked >= policy.minimum && engine.sequence(passed, checked).high < policy.threshold) {
        item = retire(item, 'Below quality target', false, 'evidence', { report: batch });
      } else item = update('evidence', item, { report: batch }, Boolean(hold));
    }
    const result = item.blocked ? 'Critical failure' : refusal ?? status(item);
    for (const route of [...active.values()]) if (sameTask(route, item)) review(route);
    // Bad news acts at once. If it could not be written, a restart forgets it, so the sender must know.
    return { status: result, ...(hold && { hold }), ...(repeated && { repeated: true }), ...(after && { after }), ...(broken && { saved: false }) };
  }

  function block(item, fields) {
    item.blocked = journal.sequence + 1;
    return retire(item, 'Critical failure', false, 'critical', fields);
  }

  function recordFor({ task, current, candidate }) {
    const key = workload({ task, current, candidate });
    const previous = evidence.get(key);
    if (previous) return { ...previous, seen: [...previous.seen] };
    return { task, current, candidate, since: today(), starts: 0, seen: [],
      prices: prices(configured, current, candidate), targets: targets(current, candidate) };
  }

  // Keep identities, never prompts. A digest also recognizes a report with edited totals.
  // Equal counts mean the same checks, unless a new digest and the date of the newest check say otherwise.
  function remember(item, { checked, passed, digest, newest }) {
    const counts = checked + '/' + passed;
    const repeated = digest && newest ? item.seen.includes(digest) : item.seen.includes(counts) || (digest && item.seen.includes(digest));
    if (repeated) return true;
    for (const key of [counts, digest]) if (key && !item.seen.includes(key)) item.seen.push(key);
    return repeated;
  }

  // End both sources together. Keep the critical block, batch identities and the cost of another start.
  function retire(place, reason, failed = false, action = 'reset', fields = {}) {
    const item = place.seen && !place.all ? { ...place, seen: [...place.seen] } : recordFor(place);
    const card = cards.get(item.task, item.current, item.candidate);
    if (card || item.totals) remember(item, item.totals ?? { checked: card.pairs, passed: card.passed });
    if (!failed && (!item.forgotten || card || item.copy)) item.starts = Math.max(item.starts, cards.raw(item)?.starts ?? 0) + 1;
    const sequence = journal.sequence + 1;
    Object.assign(item, { failed, forgotten: reason, reason, through: today(), ...((['roll back', 'evidence', 'repeat'].includes(action) || failed || item.failed || fields.halted) && { ended: today() }),
      sequence, epoch: sequence, targets: targets(item.current, item.candidate) });
    if (action !== 'expire') item.cancelled = sequence;
    if (!failed) { delete item.copy; delete item.totals; }
    if (reason === modelChanged || action === 'clear') delete item.hold;
    if (reason === modelChanged || !item.prices) {
      item.prices = prices(configured, item.current, item.candidate);
      delete item.repriced;
      delete item.priceDay;
    }
    if (action === 'roll back' || fields.halted) {
      item.forgotten = 'More samples needed';
      item.reason = 'Automatic rollback. New checks needed. ' + reason;
    }
    const result = update(action, item, { reason, ...fields }, action !== 'clear');
    cards.reset(item, failed);
    return result;
  }

  /**
   * A person accepts that a serious mistake is solved. The old counts go too, so new evidence is needed. The statements that
   * reported it go with it. Every other no stays and is named. To lift one, name its `writer`.
   */
  function clear({ task, current, candidate, reason, writer }) {
    if (typeof reason !== 'string' || !reason.trim()) throw new Refused('Give a reason', 400);
    const place = { task, current, candidate }, noes = () => [...statements.get(workload(place))?.values() ?? []].filter(one => one.says === 'no'), words = one => one.writer + ': ' + one.reason;
    // The block goes together with every serious statement behind it, also one that a later statement of its writer replaced.
    const blocks = writer === undefined && typeof task === 'string' ? blocksOf(place) : [], chosen = noes().filter(one => writer === undefined ? blocks.length && one.serious : one.writer === writer);
    const marks = new Map(chosen.map(one => [one.writer, [mark(one)]]));
    if (blocks.length) for (const one of statements.get(workload(place))?.values() ?? []) if (one.heard.length) marks.set(one.writer, [...new Set([...(marks.get(one.writer) ?? []), ...one.heard])]);
    if (!blocks.length && !chosen.length) throw new Refused(noes().length ? 'Nothing was lifted. This stands: ' + noes().map(words).join(' ') + ' Name the writer to lift it' : 'Nothing to lift for this task and these models', noes().length ? 409 : 404);
    for (const item of blocks) retire({ ...item, blocked: undefined, critical: undefined }, 'More samples needed', false, 'clear', { by: 'operator', reason, share: 0 });
    for (const [by, list] of marks) commit(event('lift', place, { by: 'operator', reason, writer: by, marks: list }));
    const route = find(task, current);
    if (route?.candidate === candidate) allowed(route);
    return { status: status(place), lifted: [...(blocks.length ? ['Critical failure'] : []), ...chosen.map(words)], still: noes().map(words) };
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
      route.override = journal.sequence + 1;
      const { pairs = 0, failed = 0, missed = false } = cards.get(task, current, candidate) ?? {};
      route.accepted = { pairs, failed, missed };
    }
    const basis = evidence.get(workload(route));
    if (!override) Object.assign(route, { penalty: penaltyOf(route), since: journal.sequence });
    const details = { by: 'operator', evidence: result, ...(override && { override }) };
    if (result !== 'Recommend' && !override) {
      const no = result === stopped && standing(route), detail = no ? no.writer + ': ' + no.reason : basis?.hold || (result === 'More samples needed' && basis?.reason);
      const reason = 'Not enough evidence for a switch: ' + result.toLowerCase() + (detail ? '. ' + detail : '');
      commit(event('refuse', route, { ...details, reason, share: 0, ...(result === stopped && judged(route) === 'Recommend' && { halted: true }) }));
      throw new Refused(reason);
    }
    commit(event('promote', route, { ...details, share: route.share, route }));
    return route;
  }

  function end(route, reason, by) {
    const live = windowOf(route.id);
    const entry = event('roll back', route, { by, reason, ...(by === 'statement' && route.override && { covered: route.override }), from: route.share, share: 0,
      live: { candidate: totals(live.candidate), current: totals(live.current) } });
    // A slow answer says nothing about whether it is right, so the checks stay. Only a person starts the switch again.
    if (['operator', 'statement'].includes(by) || /^Slow responses/.test(reason)) commit(entry, true);
    else retire(route, reason, false, 'roll back', entry);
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
    const next = result.action === 'advance' ? { ...route, step: route.step + 1, share: result.share, stepStarted: now() }
      : { ...route, state: 'complete' };
    commit(event(result.action, route, { by: 'guard', reason: result.reason, from: route.share, share: next.share, live: seen, route: next }));
  }

  /**
   * An answer pair of a completed switch. Only known failures count here: text that nobody has
   * graded says nothing yet. The newest 200 pairs decide, so a good past cannot hide a change.
   */
  function compared(pair) {
    const route = find(pair.task, pair.currentModel);
    if (pair.review?.critical === true) {
      block(recordFor({ task: pair.task, current: pair.currentModel, candidate: pair.candidateModel }), { critical: 1, by: 'grade' });
      if (route?.candidate === pair.candidateModel) review(route);
      return;
    }
    if (route?.candidate !== pair.candidateModel) {
      status({ task: pair.task, current: pair.currentModel, candidate: pair.candidateModel });
      return;
    }
    if (route.paused || route.state !== 'complete') return review(route);
    const outcome = outcomeOf(pair);
    commit(event('check', route, { outcome }), outcome === 'fail');
    const list = checks.get(route.id);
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
      if (route.targets !== targets(route.current, route.candidate)) end(route, modelChanged, 'gateway');
      else if (route.override) allowed(route);
    }
  }
  function quality(id) {
    const list = checks.get(id) ?? [];
    return { pairs: list.length, failed: list.filter(outcome => outcome === 'fail').length, unscored: list.filter(outcome => outcome === 'unscored').length };
  }

  /** Choose a model for one request. The returned step ties the result to the right share. */
  function pick(tags, current) {
    const route = find(tags.task, current);
    // A problem with the log must never fail the user's request. The current model answers it.
    try { if (!route || !retry() || !allowed(route)) return null; } catch { return null; }
    // A sticky split keeps each person on one model, and only adds people as the share grows.
    const point = route.split === 'random' ? random()
      : createHash('sha256').update(route.id + '\n' + tags.employee).digest().readUInt32BE() / 2 ** 32;
    if (point < route.share) {
      try { commit(event('request', route)); } catch { return null; }
    }
    return { id: route.id, step: route.step, complete: route.state === 'complete', candidate: point < route.share ? route.candidate : null };
  }

  function record(choice, side, result) {
    const route = active.get(choice.id);
    if (!route || route.paused || route.step !== choice.step) return; // Started before the last change.
    // A failure counts at once and is written later. A good result that cannot be written is left out.
    try { commit(event('result', route, { side, result, size }), !result.ok); } catch { return; }
    review(route);
  }

  return { check, named, pick, status, decisions, record, compared, promote: naming(promote), rollback: naming(rollback), supply: naming(supply), state: naming(say), clear: naming(clear), forget, retry, find, quality,
    commit, copy, writable: () => !broken, stamp: () => journal.sequence,
    accepts: (pair, stamp) => !(evidence.get(workload({ task: pair.task, current: pair.currentModel, candidate: pair.candidateModel }))?.epoch > stamp),
    active: () => active.values(),
    critical: () => [...evidence.values()].filter(item => item.blocked),
    blocked: item => Boolean(evidence.get(workload(item))?.blocked),
    list: () => [...active.values()].map(({ targets: _, since: _since, ...route }) => ({ ...route, ...(route.paused && { share: 0 }), ...(broken && { share: 0, paused: true, note: 'Cannot write rollouts.jsonl' }), checks: quality(route.id), live: { candidate: totals(windowOf(route.id).candidate), current: totals(windowOf(route.id).current) } })) };
}

module.exports = { routes, Refused };
