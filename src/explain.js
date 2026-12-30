// The decision for one workload in plain words, for a reader who knows no statistics: what to do, the
// one main reason, what would change it and how many more checks that takes. The engine decides.
const InferExplain = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const engine = inPage ? InferEngine : require('./engine');
  const policy = inPage ? InferPolicy : require('./policy');

  const count = n => n.toLocaleString('en-US');
  const plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');
  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    ...(micros && Math.abs(micros) < 5000 ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 } : { maximumFractionDigits: Math.abs(micros) >= 1e8 ? 0 : 2 }) });
  // "9 of 10" reads easier than "90%", and other targets stay exact.
  const goal = threshold => Number.isInteger(Math.round(threshold * 1000) / 100) ? Math.round(threshold * 10) + ' of 10' : Math.round(threshold * 1000) / 10 + ' of 100';
  const round = n => n < 20 ? n : n < 200 ? Math.ceil(n / 5) * 5 : Math.ceil(n / 50) * 50;

  /**
   * `change` is the drift of the workload and `ending` the notices about models that end. `more` is
   * the number of further checks if they stay as good, 0 if no more are needed, and null if checks
   * cannot change the decision.
   */
  function explain(item, limits, { change, ending = {} } = {}) {
    const words = judge(item, limits, { change, ending });
    // "Keep it" would be wrong advice for a model that is about to end.
    if (!ending.current?.urgent || words.tone === 'go') return words;
    return { ...words, decision: item.current + ' ends, and ' + item.candidate + ' is not ready to replace it', reason: ending.current.text + ' ' + words.reason,
      changes: words.changes + ' Test ' + ending.current.to + ' or another model in time.' };
  }

  function judge(item, limits, { change, ending }) {
    const { minimum, threshold } = policy.check(limits), { current, candidate, checked, passed, critical } = item;
    const proof = policy.evidence(item, { minimum, threshold }), keep = 'Keep ' + current, good = count(passed) + ' of ' + plural(checked, 'checked answer') + (passed === 1 ? ' was' : ' were') + ' good enough';
    if (ending.candidate?.urgent) return { tone: 'stop', decision: 'Do not switch to ' + candidate, reason: ending.candidate.text,
      changes: 'Test ' + ending.candidate.to + ' or another model. Checks of ' + candidate + ' say nothing about a different model.', more: null };
    if (critical) return { tone: 'stop', decision: keep, reason: candidate + ' made ' + plural(critical, 'serious mistake') + ' in ' + plural(checked, 'checked answer') + '.',
      changes: 'Find the cause first. No number of good answers makes up for a serious mistake.', more: null };
    if (!item.cost) return { tone: 'stop', decision: keep, reason: 'The file shows no cost for these requests, so there is nothing to save.', changes: 'A file with the real cost.', more: null };
    if (item.candidateCost >= item.cost) return { tone: 'stop', decision: keep, reason: candidate + ' would not be cheaper: ' + usd(item.candidateCost) + ' instead of ' + usd(item.cost) + ' for the same requests.',
      changes: 'A lower price, or a cheaper model.', more: null };
    if (engine.savesNothing(item, { minimum, threshold })) return { tone: 'stop', decision: keep,
      reason: candidate + ' is cheaper for each request, but ' + count(checked - passed) + ' of ' + plural(checked, 'checked answer') + ' were not good enough. Asking ' + current + ' again for that share would cost more than you save.',
      changes: 'Fewer bad answers, or a lower price.', more: null };
    if (proof.stage === 'Ready' && change?.status === 'Worse') return { tone: 'wait', decision: 'Wait with the switch', reason: 'The newest answers were worse: ' + count(change.recent.passed) + ' of ' + count(change.recent.checked)
      + ' were good enough, against ' + count(change.before.passed) + ' of ' + count(change.before.checked) + ' before.', changes: 'Find out what changed, then look at the next answers.', more: null };
    if (proof.stage === 'Ready') return { tone: 'go', decision: 'Switch to ' + candidate + ', step by step',
      reason: good + ', and nobody found a serious mistake. That is strong support for at least ' + goal(threshold) + ' good answers on requests like these.',
      changes: 'A serious mistake, or clearly worse answers. Then go back to ' + current + '.', more: 0 };
    if (!checked) return { tone: 'wait', decision: keep + ' for now', reason: 'Nobody has checked an answer of ' + candidate + ' yet.',
      changes: 'Checked answers that are good enough.', first: true, more: (policy.checksNeeded({ passed: 1, checked: 1, penalty: item.penalty }, { minimum, threshold }) ?? NaN) + 1 || null };
    if (proof.needed > 0) return { tone: 'wait', decision: keep + ' for now', reason: good + '. That looks good, but with so few checks it can still be luck.',
      changes: 'More checked answers that are as good as these.', more: proof.needed };
    if (proof.status === 'Below quality target') return { tone: 'stop', decision: keep, reason: 'Only ' + good + '. The goal is at least ' + goal(threshold) + ', and there are enough checks to see that ' + candidate + ' misses it.',
      changes: 'Better instructions for ' + candidate + ', or another model.', more: null };
    // The rate is at or under the goal, but the checks do not prove a miss yet.
    return { tone: 'wait', decision: keep + ' for now', open: true, more: null,
      reason: good + '. That is ' + (passed / checked > threshold ? 'just above' : passed / checked === threshold ? 'exactly' : 'under') + ' the goal of ' + goal(threshold) + ', but too close or too few to be sure.',
      changes: 'Better results in further checks, better instructions for ' + candidate + ', or another model.' };
  }

  const checks = ({ more, first, open }) => open ? 'Nobody can say. It depends on how good the next answers are' : more === null ? 'More checks would not change this' : more === 0 ? 'None to start. Keep checking a few after the switch' : 'About ' + count(round(more)) + (first ? ', if all of them are good enough' : ' more, if they stay as good');

  /**
   * What caution costs and what it avoids: money already measured, and bad answers as a range. They
   * stay two facts, because nobody has measured what a bad answer costs. `days` is the length of the
   * period behind the costs. Null when the candidate would not be cheaper.
   */
  function caution(item, limits, days) {
    const { threshold } = policy.check(limits), extra = item.cost - item.candidateCost, { current, candidate } = item;
    if (extra <= 0) return null;
    const { low, high } = engine.sequence(item.passed, item.checked, 0.05 / (item.penalty ?? 1));
    // Rounded outwards, so the range never looks narrower than it is.
    const least = Math.floor((1 - high) * 100 + 1e-9), most = Math.ceil((1 - low) * 100 - 1e-9), limit = Math.round((1 - threshold) * 100), ready = engine.verdict(item, limits) === 'Recommend';
    const money = current + ' cost ' + usd(extra) + ' more ' + (days > 1 ? 'in these ' + count(days) + ' days' : 'on this day') + ' than ' + candidate + ' would have, by the costs in this file.';
    const range = least === most ? 'about ' + most : 'between ' + least + ' and ' + most;
    return { extra, least, most, limit, checked: item.checked > 0,
      wait: money + (ready ? ' That is what a switch can save.' : item.critical ? ' That is the price of keeping serious mistakes out.' : ' It is a missed saving only if ' + candidate + ' turns out to be good enough.'),
      risk: item.checked ? 'Of 100 answers of ' + candidate + ', ' + range + ' could be bad. The limit is ' + limit + '.' + (ready || item.critical ? '' : most > limit && least <= limit ? ' More checks make this range smaller.' : '')
        : 'Nobody knows yet how many answers of ' + candidate + ' would be bad. The limit is ' + limit + ' of 100.' };
  }

  return { explain, checks, goal, caution };
})();
if (typeof module !== 'undefined') module.exports = InferExplain;
