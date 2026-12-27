'use strict';

const { createHash } = require('node:crypto');
const { decide } = require('../src/compare');
const { verdict, sequence } = require('../src/engine');

const keep = 30; // Days of history. Older pairs say little about the models in use now.
const remembered = 2000; // Requests per card that are recognized when they come again.
const fields = ['pairs', 'passed', 'failed', 'unscored', 'cost', 'candidateCost', 'priced'];

// The same question asked again is not new evidence. Spaces and capital letters do not count.
const fingerprint = messages => createHash('sha256').update(JSON.stringify(messages).toLowerCase().replace(/(\\[nrt]|\s)+/g, ' ')).digest('base64url').slice(0, 12);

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

  function summary({ task, current, candidate, repeated, days }) {
    const total = Object.fromEntries(fields.map(field => [field, Object.values(days).reduce((sum, day) => sum + day[field], 0)]));
    const row = passed => ({ cost: total.cost, candidateCost: total.candidateCost, checked: total.pairs, passed, critical: 0 });
    // An unscored pair never helps the candidate, so it counts as not passed for the verdict.
    // Known failures alone can prove that the target is missed.
    const missed = total.pairs >= limits.minimum && sequence(total.pairs - total.failed, total.pairs).high < limits.threshold;
    const strict = verdict(row(total.passed), limits);
    return { task, current, candidate, ...total, repeated, missed,
      status: missed ? 'Below quality target' : strict === 'Below quality target' ? 'Needs review' : strict };
  }

  return {
    add,
    get(task, current, candidate) {
      const card = cards.get(JSON.stringify([task, current, candidate]));
      return card && summary(card);
    },
    list: () => [...cards.values()].map(summary),
    save: () => [...cards.values()]
  };
}

module.exports = { scorecards };
