'use strict';

const { createHash } = require('node:crypto');
const { decide, requestKey } = require('../src/compare');
const { verdict, sequence, standing, failing } = require('../src/engine');

const keep = 30; // Days of cost history. Quality counts from the first pair, see `summary`.
const remembered = 2000; // Requests per card that are recognized when they come again.
const fields = ['pairs', 'passed', 'failed', 'unscored', 'cost', 'candidateCost', 'priced'];

// The same question asked again is not new evidence.
const fingerprint = (messages, copies) => createHash('sha256').update(requestKey(messages, copies)).digest('base64url').slice(0, 12);

// An unscored pair never helps the candidate. Known failures alone can prove a miss.
function decision(row, limits, prices = row) {
  const { cost, candidateCost, pairs, passed, failed, critical = 0 } = row;
  const missed = pairs >= limits.minimum && sequence(pairs - failed, pairs, limits.alpha).high < limits.threshold;
  const strict = verdict({ cost, candidateCost, checked: pairs, passed, critical }, limits);
  // A few known prices say nothing about the others, which can be the dear ones.
  if (!missed && prices.priced !== undefined && ['Recommend', 'No savings'].includes(strict) &&
      prices.priced < Math.max(limits.minimum, 0.8 * (prices.pairs - prices.failed))) return { missed, status: 'Cost unknown' };
  return { missed, status: missed ? 'Below quality target' : strict === 'Below quality target' ? 'Needs review' : strict };
}

/**
 * Automatic results per task and model pair. These checks see failed calls, wrong tools,
 * broken JSON and exact matches. They cannot grade other text, so such a pair is "unscored".
 * `targets` names the models behind a pair of names. Results of other models are discarded.
 */
function scorecards(saved = [], limits, targets = (current, candidate) => current + '\n' + candidate) {
  const cards = new Map(saved.map(card => card.all ? card : { ...card, people: {}, all: Object.fromEntries(['pairs', 'passed', 'failed'].map(field =>
    [field, Object.values(card.days ?? {}).reduce((sum, day) => sum + day[field], 0)])) }).filter(card => card.targets === targets(card.current, card.candidate)).map(card => [JSON.stringify([card.task, card.current, card.candidate]), card]));

  // Older days can lack the count or one side of the price. Keep only matched amounts.
  const known = amount => Number.isSafeInteger(amount) && amount >= 0;
  for (const card of cards.values()) for (const day of Object.values(card.days)) {
    if (![day.priced, day.cost, day.candidateCost].every(known)) day.priced = day.cost = day.candidateCost = 0;
  }

  function add(pair) {
    const { task, currentModel: current, candidateModel: candidate, date } = pair;
    const key = JSON.stringify([task, current, candidate]);
    if (!cards.has(key)) cards.set(key, { task, current, candidate, targets: targets(current, candidate), since: date, repeated: 0, seen: [], days: {}, all: { pairs: 0, passed: 0, failed: 0 }, people: {} });
    const card = cards.get(key), { days, seen } = card;
    if (pair.messages) {
      const print = fingerprint(pair.messages, limits.copies);
      if (seen.includes(print)) { card.repeated++; return; }
      seen.push(print);
      if (seen.length > remembered) seen.shift();
    }
    const day = days[date] ??= Object.fromEntries(fields.map(field => [field, 0]));
    const { outcome } = decide(pair);
    day.pairs++;
    day[outcome === 'pass' ? 'passed' : outcome === 'fail' ? 'failed' : 'unscored']++;
    // Only a code of the person is kept, to notice when the candidate fails for somebody.
    const id = createHash('sha256').update(task + '\n' + pair.employee).digest('base64url').slice(0, 12), person = card.people[id] ??= [0, 0];
    card.all.pairs++;
    person[0]++;
    if (outcome === 'pass') card.all.passed++;
    if (outcome === 'fail') { card.all.failed++; person[1]++; }
    // A failed call costs little, so it must not make the candidate look cheaper.
    if (!pair.candidate.error && known(pair.current.costMicros) && known(pair.candidate.costMicros)) {
      day.priced++;
      day.cost += pair.current.costMicros;
      day.candidateCost += pair.candidate.costMicros;
    }
    for (const old of Object.keys(days).sort().slice(0, -keep)) delete days[old];
  }

  // Several candidates for one task have several chances of a wrong approval. Files from before
  // `since` existed fall back to their oldest day.
  const candidates = (task, current) => [...cards.values()].filter(card => card.task === task && card.current === current)
    .map(card => ({ candidate: card.candidate, since: card.since ?? Object.keys(card.days).sort()[0] ?? '' }));
  const own = card => standing(candidates(card.task, card.current), card.candidate, limits.threshold).penalty;
  // The checks already prove that this candidate misses the target.
  const hopeless = (task, current, candidate) => { const card = cards.get(JSON.stringify([task, current, candidate])); return Boolean(card && summary(card, own(card)).missed); };

  /**
   * Cost comes from the last 30 days, because prices change. Quality comes from every pair of these
   * two models. A window would start the evidence again every month, and each new start is another
   * chance to approve a bad model by luck. A recent drop still counts: the window can only take away.
   */
  function summary({ task, current, candidate, repeated, days, all, people }, penalty) {
    const recent = Object.fromEntries(fields.map(field => [field, Object.values(days).reduce((sum, day) => sum + day[field], 0)]));
    const total = { ...recent, ...all, unscored: all.pairs - all.passed - all.failed }, share = { ...limits, alpha: 0.05 / penalty };
    const result = decision(total, share, recent), weak = failing(Object.values(people).map(([pairs, failed]) => ({ checked: pairs, passed: pairs - failed })), limits);
    const missed = result.missed || Boolean(weak) || decision(recent, share).missed;
    return { task, current, candidate, ...total, repeated, ...result, ...(missed && { missed, status: 'Below quality target' }), ...(weak && !result.missed && { person: weak }) };
  }

  /** Start again for every card with this model. */
  function forget(model) {
    for (const card of cards.values()) if (card.current === model || card.candidate === model) Object.assign(card, { days: {}, seen: [], repeated: 0, all: { pairs: 0, passed: 0, failed: 0 }, people: {} });
  }

  return {
    add, forget, hopeless,
    candidates,
    /** `penalty` comes from a caller that knows of more candidates than the cards show. */
    get(task, current, candidate, penalty = 1) {
      const card = cards.get(JSON.stringify([task, current, candidate]));
      return card && summary(card, Math.max(penalty, own(card)));
    },
    list: () => [...cards.values()].map(card => summary(card, own(card))),
    save: () => [...cards.values()]
  };
}

module.exports = { scorecards, decision };
