'use strict';

const { prices } = require('./config');
const { createHash } = require('node:crypto');
const { decide, requestKey } = require('../src/compare');
const { verdict, sequence, standing, failing } = require('../src/engine');

const keep = 30; // Days of cost history. Quality counts from the first pair, see `summary`.
const remembered = 2000; // Requests per card that are recognized when they come again.
const fields = ['pairs', 'passed', 'failed', 'unscored', 'cost', 'candidateCost', 'priced', 'answered'];

// Two unfinished answers tell us nothing about which model would have succeeded.
const outcomeOf = pair => pair.current.cut && pair.candidate.cut && !pair.review?.critical ? 'unscored' : decide(pair).outcome;

// The same question asked again is not new evidence.
const fingerprint = (messages, copies) => createHash('sha256').update(requestKey(messages, copies)).digest('base64url').slice(0, 12);

// An unscored pair never helps the candidate. Known failures alone can prove a miss.
function decision(row, limits, prices = row) {
  const { cost, candidateCost, pairs, passed, failed, critical = 0 } = row;
  const missed = pairs >= limits.minimum && sequence(pairs - failed, pairs, limits.alpha).high < limits.threshold;
  const strict = verdict({ cost, candidateCost, checked: pairs, passed, critical }, limits);
  // A few known prices say nothing about the others, which can be the dear ones.
  if (!missed && prices.priced !== undefined && ['Recommend', 'No savings'].includes(strict) &&
      prices.priced < Math.max(limits.minimum, 0.8 * (prices.answered ?? (prices.pairs - prices.failed)))) return { missed, status: 'Cost unknown' };
  // Without grades nobody knows what repeated answers would cost, so ungraded pairs are no missing saving.
  const best = strict === 'No savings' && verdict({ cost, candidateCost, checked: pairs, passed: pairs - failed, critical }, limits);
  const open = strict === 'Below quality target' || (best && best !== 'No savings');
  return { missed, status: missed ? 'Below quality target' : open ? 'Needs review' : strict };
}

// Each discarded batch is another chance to approve the same candidate. Count it like an earlier day.
function penaltyFor(tested, candidate, threshold) {
  const first = new Map();
  let starts = 0, compared = 1;
  for (const item of tested) {
    const since = item.since ?? '';
    if (!first.has(item.candidate) || since < first.get(item.candidate)) first.set(item.candidate, since);
    if (item.candidate === candidate) starts = Math.max(starts, item.starts ?? 0);
    compared = Math.max(compared, item.compared ?? 1);
  }
  const earlier = Array.from({ length: starts }, (_, i) => ({ since: String(i) }));
  const names = [...first].map(([name, since]) => ({ candidate: name, since: '~' + since }));
  const { penalty } = standing([...earlier, ...names], candidate, threshold);
  return Math.max(penalty, compared);
}

/**
 * Automatic results per task and model pair. These checks see failed calls, wrong tools,
 * broken JSON and exact matches. They cannot grade other text, so such a pair is "unscored".
 * `targets` names the models behind a pair of names. Results of other models are discarded.
 */
function scorecards(saved = [], limits, targets = (current, candidate) => current + '\n' + candidate, changed = () => {}, write) {
  const cards = new Map(saved.map(card => card.all ? card : { ...card, people: {}, all: Object.fromEntries(['pairs', 'passed', 'failed'].map(field =>
    [field, Object.values(card.days ?? {}).reduce((sum, day) => sum + day[field], 0)])) }).map(card => [JSON.stringify([card.task, card.current, card.candidate]), card]));

  // Older days can lack the count or one side of the price. Keep only matched amounts.
  const known = amount => Number.isSafeInteger(amount) && amount >= 0;
  for (const card of cards.values()) {
    if (card.targets !== targets(card.current, card.candidate)) reset(card);
    for (const day of Object.values(card.days)) {
      day.answered ??= day.pairs - day.failed;
      if (![day.priced, day.cost, day.candidateCost].every(known)) day.priced = day.cost = day.candidateCost = 0;
    }
  }

  let models, penaltyOf, epochOf = () => undefined, before = () => {}, clock = Date.now;
  function reprice(card) {
    const quote = prices(models, card.current, card.candidate);
    if (!models || card.prices === quote) return;
    card.prices = quote;
    card.repriced = true;
    for (const day of Object.values(card.days)) day.cost = day.candidateCost = day.priced = day.answered = 0;
    changed();
  }
  function configure(configured) {
    models = configured;
    for (const card of cards.values()) reprice(card);
  }

  const cardFor = ({ task, current, candidate }, date, epoch) => {
    const key = JSON.stringify([task, current, candidate]);
    if (!cards.has(key)) cards.set(key, { task, current, candidate, epoch, targets: targets(current, candidate), prices: prices(models, current, candidate), since: date, repeated: 0, seen: [], days: {}, all: { pairs: 0, passed: 0, failed: 0 }, people: {} });
    return cards.get(key);
  };

  /** What a compared answer adds to a card. The log keeps the same facts, without any text. */
  function add(pair) {
    const place = { task: pair.task, current: pair.currentModel, candidate: pair.candidateModel };
    before(place);
    const card = cardFor(place, pair.date, epochOf(place));
    reprice(card);
    const outcome = outcomeOf(pair), print = pair.messages && fingerprint(pair.messages, limits.copies), repeat = Boolean(print && card.seen.includes(print));
    const costs = !pair.candidate.error && known(pair.current.costMicros) && known(pair.candidate.costMicros) ? [pair.current.costMicros, pair.candidate.costMicros] : undefined;
    const facts = { outcome, date: pair.date, at: clock(), ...(print && { print }), ...(repeat && { repeat }), ...(costs && { costs }), ...(!card.event && { first: true }),
      person: createHash('sha256').update(pair.task + '\n' + pair.employee).digest('base64url').slice(0, 12) };
    if (write) card.event = write(place, { checked: card.all.pairs + (repeat ? 0 : 1), passed: card.all.passed + (!repeat && outcome === 'pass' ? 1 : 0) }, facts);
    return count(card, facts);
  }

  function count(card, { outcome, date, at, print, repeat, costs, person: id }) {
    // Only a code of the person is kept, to notice when the candidate fails for somebody. This check
    // can only stop a switch, so it sees near copies too.
    const { days, seen } = card, person = card.people[id] ??= [0, 0];
    person[0]++;
    if (outcome === 'fail') person[1]++;
    if (repeat) { card.repeated++; return false; }
    if (print) {
      seen.push(print);
      if (seen.length > remembered) seen.shift();
    }
    const day = days[date] ??= Object.fromEntries(fields.map(field => [field, 0]));
    card.newest = at;
    day.pairs++;
    day[outcome === 'pass' ? 'passed' : outcome === 'fail' ? 'failed' : 'unscored']++;
    card.all.pairs++;
    if (outcome === 'pass') card.all.passed++;
    if (outcome === 'fail') card.all.failed++;
    // A failed call costs little, so it must not make the candidate look cheaper.
    if (outcome !== 'fail') day.answered++;
    if (costs) {
      day.priced++;
      day.cost += costs[0];
      day.candidateCost += costs[1];
    }
    for (const old of Object.keys(days).sort().slice(0, -keep)) delete days[old];
    return true;
  }

  /** Bring a card up to the last logged comparison. False if the log no longer holds all that is missing. */
  function recover(item, list = []) {
    const old = cards.get(JSON.stringify([item.task, item.current, item.candidate]));
    const at = old?.event ? list.findIndex(({ copy }) => copy === old.event) : list[0]?.facts?.first ? -1 : undefined;
    const rest = at === undefined || (old?.event && at < 0) ? [] : list.slice(at + 1);
    if (!rest.length || rest.at(-1).copy !== item.copy || !rest.every(({ facts }) => facts)) return false;
    const card = cardFor(item, rest[0].facts.date, item.epoch);
    for (const { copy, facts } of rest) { count(card, facts); card.event = copy; }
    // These costs were measured at the logged prices. If the prices changed since, only the quality stays.
    card.prices = item.prices;
    reprice(card);
    changed();
    return true;
  }

  // Several candidates for one task have several chances of a wrong approval. Files from before
  // `since` existed fall back to their oldest day.
  const candidates = (task, current) => [...cards.values()].filter(card => card.task === task && card.current === current)
    .map(card => ({ candidate: card.candidate, starts: card.starts, since: card.since ?? Object.keys(card.days).sort()[0] ?? '' }));
  const own = card => penaltyOf?.(card) ?? penaltyFor(candidates(card.task, card.current), card.candidate, limits.threshold);
  // The checks already prove that this candidate misses the target.
  const hopeless = (task, current, candidate) => { const card = cards.get(JSON.stringify([task, current, candidate])); return Boolean(card && summary(card, own(card)).missed); };

  /**
   * Cost comes from the last 30 days, because prices change. Quality comes from every pair of these
   * two models. A window would start the evidence again every month, and each new start is another
   * chance to approve a bad model by luck. A recent drop still counts: the window can only take away.
   */
  function summary(card, penalty) {
    reprice(card);
    const { task, current, candidate, repeated, days, all, people } = card;
    const recent = Object.fromEntries(fields.map(field => [field, Object.values(days).reduce((sum, day) => sum + day[field], 0)]));
    const total = { ...recent, ...all, unscored: all.pairs - all.passed - all.failed }, share = { ...limits, alpha: 0.05 / penalty };
    const result = decision(total, share, recent), weak = failing(Object.values(people).map(([pairs, failed]) => ({ checked: pairs, passed: pairs - failed })), limits);
    const missed = result.missed || Boolean(weak) || decision(recent, share).missed;
    // Enough prices to compare the costs, whatever the answers were worth.
    const measured = recent.priced >= Math.max(limits.minimum, 0.8 * recent.answered);
    const repriced = Boolean(card.repriced && !measured);
    return { task, current, candidate, ...total, repeated, measured, ...result, ...(repriced && { repriced, status: 'Cost unknown' }), ...(missed && { missed, status: 'Below quality target' }), ...(weak && !result.missed && { person: weak }) };
  }

  function reset({ task, current, candidate, epoch }, keepFailure = false) {
    const card = cards.get(JSON.stringify([task, current, candidate]));
    if (!card) return;
    if (keepFailure) { card.epoch = epoch; changed(); return; }
    card.since ??= Object.keys(card.days).sort()[0] ?? '';
    if (card.all.pairs) card.starts = (card.starts ?? 0) + 1;
    changed();
    Object.assign(card, { targets: targets(current, candidate), epoch, newest: undefined, event: undefined, days: {}, seen: [], repeated: 0, all: { pairs: 0, passed: 0, failed: 0 }, people: {} });
  }
  function forget(model) {
    for (const card of cards.values()) if (card.current === model || card.candidate === model) reset(card);
  }

  return {
    add, recover, forget, reset, hopeless, configure,
    raw: ({ task, current, candidate }) => cards.get(JSON.stringify([task, current, candidate])),
    candidates, observe(read, expire, now, penalty) { penaltyOf = penalty; epochOf = read; before = expire; clock = now; },
    /** `penalty` comes from a caller that knows of more candidates than the cards show. */
    get(task, current, candidate, penalty) {
      const card = cards.get(JSON.stringify([task, current, candidate]));
      return card?.all.pairs ? summary(card, penalty ?? own(card)) : undefined;
    },
    list: () => [...cards.values()].filter(card => card.all.pairs).map(card => summary(card, own(card))),
    save: () => [...cards.values()]
  };
}

module.exports = { scorecards, decision, penaltyFor, outcomeOf };
