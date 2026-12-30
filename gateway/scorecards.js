'use strict';

const { createHash } = require('node:crypto');
const { decide } = require('../src/compare');
const { verdict, sequence } = require('../src/engine');

const keep = 30; // Days of history. Older pairs say little about the models in use now.
const remembered = 2000; // Requests per card that are recognized when they come again.
const fields = ['pairs', 'passed', 'failed', 'unscored', 'cost', 'candidateCost', 'priced'];

// The same question asked again is not new evidence. Spaces and capital letters do not count.
const fingerprint = messages => createHash('sha256').update(JSON.stringify(messages).toLowerCase().replace(/(\\[nrt]|\s)+/g, ' ')).digest('base64url').slice(0, 12);

// An unscored pair never helps the candidate. Known failures alone can prove a miss.
function decision({ cost, candidateCost, pairs, passed, failed, critical = 0 }, limits) {
  const missed = pairs >= limits.minimum && sequence(pairs - failed, pairs, limits.alpha).high < limits.threshold;
  const strict = verdict({ cost, candidateCost, checked: pairs, passed, critical }, limits);
  return { missed, status: missed ? 'Below quality target' : strict === 'Below quality target' ? 'Needs review' : strict };
}

/**
 * Automatic results per task and model pair. These checks see failed calls, wrong tools,
 * broken JSON and exact matches. They cannot grade other text, so such a pair is "unscored".
 * `targets` names the models behind a pair of names. Results of other models are discarded.
 */
function scorecards(saved = [], limits, targets = (current, candidate) => current + '\n' + candidate) {
  const cards = new Map(saved.filter(card => card.targets === targets(card.current, card.candidate)).map(card => [JSON.stringify([card.task, card.current, card.candidate]), card]));

  function add(pair) {
    const { task, currentModel: current, candidateModel: candidate, date } = pair;
    const key = JSON.stringify([task, current, candidate]);
    if (!cards.has(key)) cards.set(key, { task, current, candidate, targets: targets(current, candidate), repeated: 0, seen: [], days: {} });
    const card = cards.get(key), { days, seen } = card;
    if (pair.messages) {
      const print = fingerprint(pair.messages);
      if (seen.includes(print)) { card.repeated++; return; }
      seen.push(print);
      if (seen.length > remembered) seen.shift();
    }
    const day = days[date] ??= Object.fromEntries(fields.map(field => [field, 0]));
    const { outcome } = decide(pair);
    day.pairs++;
    day[outcome === 'pass' ? 'passed' : outcome === 'fail' ? 'failed' : 'unscored']++;
    // A failed call costs little, so it must not make the candidate look cheaper.
    if (!pair.candidate.error && pair.current.costMicros !== null && pair.candidate.costMicros !== null) {
      day.priced++;
      day.cost += pair.current.costMicros;
      day.candidateCost += pair.candidate.costMicros;
    }
    for (const old of Object.keys(days).sort().slice(0, -keep)) delete days[old];
  }

  // Several candidates for one task have several chances of a wrong approval.
  const candidates = (task, current) => [...cards.values()].filter(card => card.task === task && card.current === current).map(card => card.candidate);

  function summary({ task, current, candidate, repeated, days }, compared) {
    const total = Object.fromEntries(fields.map(field => [field, Object.values(days).reduce((sum, day) => sum + day[field], 0)]));
    return { task, current, candidate, ...total, repeated, ...decision(total, { ...limits, alpha: 0.05 / Math.max(1, compared) }) };
  }

  /** Start again for every card with this model. */
  function forget(model) {
    for (const card of cards.values()) if (card.current === model || card.candidate === model) Object.assign(card, { days: {}, seen: [], repeated: 0 });
  }

  return {
    add, forget,
    candidates,
    /** `compared` is the number of candidates, if the caller knows of more than the cards show. */
    get(task, current, candidate, compared = 1) {
      const card = cards.get(JSON.stringify([task, current, candidate]));
      return card && summary(card, Math.max(compared, candidates(task, current).length));
    },
    list: () => [...cards.values()].map(card => summary(card, candidates(card.task, card.current).length)),
    save: () => [...cards.values()]
  };
}

module.exports = { scorecards, decision };
