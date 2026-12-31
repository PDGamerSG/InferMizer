// The decision for one workload in plain words, for a reader who knows no statistics: what to do, the
// one main reason, what would change it and how many more checks that takes. The engine decides.
const InferExplain = (() => {
  const inPage = typeof InferEngine !== 'undefined';
  const engine = inPage ? InferEngine : require('./engine');
  const policy = inPage ? InferPolicy : require('./policy');
  const { estimate } = inPage ? InferWorth : require('./worth');

  const count = n => n.toLocaleString('en-US');
  const plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');
  const usd = micros => (micros / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD',
    ...(micros && Math.abs(micros) < 5000 ? { minimumFractionDigits: 0, maximumSignificantDigits: 2 } : { maximumFractionDigits: Math.abs(micros) >= 1e8 ? 0 : 2 }) });
  // "9 of 10" reads easier than "90%", and other targets stay exact.
  const goal = threshold => Number.isInteger(Math.round(threshold * 1000) / 100) ? Math.round(threshold * 10) + ' of 10' : Math.round(threshold * 1000) / 10 + ' of 100';
  const round = n => n < 20 ? n : n < 200 ? Math.ceil(n / 5) * 5 : Math.ceil(n / 50) * 50;

  /**
   * `change` is the drift of the workload and `ending` the notices about models that end. `more` is
   * the number of further checks if they stay as good, 0 if no more are needed, and null when there is no estimate.
   */
  function explain(item, limits, { change = item.change, ending = item.ending ?? {} } = {}) {
    const words = judge(item, limits, { change, ending });
    // "Keep it" would be wrong advice for a model that is about to end.
    if (!ending.current?.urgent || words.tone === 'go') return words;
    return { ...words, decision: item.current + ' ends, and ' + item.candidate + ' is not ready to replace it', reason: ending.current.text + ' ' + words.reason,
      changes: words.changes + ' Test ' + ending.current.to + ' or another model in time.' };
  }

  function judge(item, limits, { change, ending }) {
    const { minimum, threshold } = policy.check(limits), { current, candidate, checked, passed, critical } = item;
    const proof = policy.evidence({ ...item, change, ending }, { minimum, threshold }), keep = 'Keep ' + current, good = engine.showCount(passed) + ' of ' + plural(checked, 'checked answer') + (passed === 1 ? ' was' : ' were') + ' good enough';
    if (proof.reason === 'ending') return { tone: 'stop', decision: 'Do not switch to ' + candidate, reason: ending.candidate.text,
      changes: 'Test ' + ending.candidate.to + ' or another model. Checks of ' + candidate + ' say nothing about a different model.', more: null };
    if (proof.reason === 'other') return { tone: 'stop', decision: keep,
      reason: engine.otherFailure(item),
      changes: 'Review the failure before switching anyone on this task.', more: null };
    if (proof.reason === 'unmatched') return { tone: 'stop', decision: keep,
      reason: plural(item.unmatched, 'serious mistake') + ' for this task and model pair had no matching usage.',
      changes: 'Review these failures and open the complete usage file.', more: null };
    if (critical) return { tone: 'stop', decision: keep, reason: candidate + ' made ' + plural(critical, 'serious mistake') + ' in ' + plural(checked, 'checked answer') + '.',
      changes: 'Find the cause first. No number of good answers makes up for a serious mistake.', more: null };
    if (proof.reason === 'disagree' && proof.newer) return { tone: 'stop', decision: 'Totals disagree',
      reason: 'The usage file shows version ' + proof.newer + ' of ' + candidate + '. The single checks ' + (item.version ? 'are for version ' + item.version : 'name no version') + '.',
      changes: 'Check answers of version ' + proof.newer + ' and add them.', more: null };
    if (proof.reason === 'disagree' && proof.fall) return { tone: 'stop', decision: 'Totals disagree',
      reason: 'In the usage totals, ' + count(proof.fall.bad) + ' of the newest ' + count(proof.fall.checked) + ' answers failed, more than your goal allows. The single checks do not show this.',
      changes: 'Check the failed answers and correct any errors in the usage file.', more: null };
    if (proof.reason === 'disagree') return { tone: 'stop', decision: 'Totals disagree',
      reason: 'The usage totals show ' + count(item.dailyTotals.passed) + ' of ' + count(item.dailyTotals.checked) + ' passed, below your goal. The single checks show ' + engine.showCount(passed) + ' of ' + count(checked) + '.',
      changes: 'Check the failed answers and correct any errors in the usage file.', more: null };
    if (proof.reason === 'veto' && item.veto.status === 'On hold') return { tone: 'wait', decision: 'Not yet', reason: 'The checks look good so far, but the person who wrote the checks file was not ready. ' + (item.veto.reason ?? ''),
      changes: 'Finish there, export the checks again and add the new file.', more: null };
    if (proof.reason === 'veto') return { tone: 'stop', decision: keep, reason: 'The checks alone look good, but the checks file says no. ' + (item.veto.reason ?? item.veto.status) + (/[.!?]$/.test(item.veto.reason ?? '') ? '' : '.'),
      changes: 'Solve the cause and export the checks again. Then open only the new file.', more: null };
    if (proof.reason === 'totals') return { tone: 'wait', decision: 'Totals only', reason: 'These are daily totals. To approve a switch, open the checks file from the judge.',
      changes: 'Choose Add checks and select the JSONL file.', single: true, more: null };
    if (proof.reason === 'judge') return { tone: 'wait', decision: keep, reason: 'The judge is not proven. Both the full set and the trusted checks must support a switch.',
      changes: 'Read and label more answers on the judge page.', more: null };
    if (proof.reason === 'cost') return { tone: 'wait', decision: keep, reason: 'Some checks have no price.', changes: 'Supply both costs for each answer.', more: null };
    if (proof.reason === 'person' && proof.weak.checked !== checked) return { tone: 'stop', decision: keep,
      reason: 'For one person, only ' + proof.weak.passed + ' of ' + proof.weak.checked + ' graded answers passed, including copies.', changes: 'Review the failed answers.', more: null };
    if (proof.reason === 'free') return { tone: 'stop', decision: keep, reason: 'The file shows no cost for these requests, so there is nothing to save.', changes: 'A file with the real cost.', more: null };
    if (proof.reason === 'price') return { tone: 'stop', decision: keep, reason: candidate + ' would not be cheaper: ' + usd(item.candidateCost) + ' instead of ' + usd(item.cost) + ' for the same requests.',
      changes: 'A lower price, or a cheaper model.', more: null };
    if (proof.reason === 'retry') return { tone: 'stop', decision: keep,
      reason: candidate + ' costs less on average, but ' + engine.showCount(checked - passed) + ' of ' + plural(checked, 'checked answer') + ' were not good enough. Asking ' + current + ' again for that share would use up at least the whole saving.', open: true,
      changes: 'Fewer bad answers, or a lower price.', more: null };
    if (proof.reason === 'overlap') return { tone: 'wait', decision: 'Wait with the switch', open: true,
      reason: 'Daily totals disagree. Some answers may appear twice.', changes: 'Open one complete file for these days.', more: null };
    if (proof.reason === 'recent') {
      const { bad, checked, allowed, from } = proof.hold;
      return { tone: 'wait', decision: 'Wait with the switch', streak: engine.wait(proof),
        reason: count(bad) + ' of the newest ' + count(checked) + ' were bad, and your goal allows ' + count(allowed) + '.',
        changes: 'Read the ' + plural(bad, 'bad answer') + ' since ' + from + '. Then check new ones.', more: proof.hold.needed };
    }
    if (proof.stage === 'Ready') return { tone: 'go', decision: 'Switch to ' + candidate + ', step by step',
      reason: good + ', and nobody found a serious mistake. That is strong support for at least ' + goal(threshold) + ' good answers on requests like these.',
      changes: 'A serious mistake, or clearly worse answers. Then go back to ' + current + '.', more: 0 };
    if (!checked) return { tone: 'wait', decision: keep + ' for now', reason: 'Nobody has checked an answer of ' + candidate + ' yet.',
      changes: 'Checked answers that are good enough.', first: true, more: (policy.checksNeeded({ passed: 1, checked: 1, penalty: item.penalty }, { minimum, threshold }) ?? NaN) + 1 || null };
    if (proof.needed > 0) return { tone: 'wait', decision: keep + ' for now', reason: good + '. That looks good, but with so few checks it can still be luck.',
      changes: 'More checked answers that are as good as these.', more: proof.needed };
    if (proof.status === 'Below quality target') return { tone: 'stop', decision: keep, reason: 'Only ' + good + '. The goal is at least ' + goal(threshold) + ', and there are enough checks to see that ' + candidate + ' misses it.',
      many: true, changes: 'Better instructions for ' + candidate + ', or another model.', more: null };
    // The rate is at or under the goal, but the checks do not prove a miss yet.
    return { tone: 'wait', decision: keep + ' for now', open: true, more: null,
      reason: good + '. That is ' + proof.position + ' the goal of ' + goal(threshold) + ', but too close or too few to be sure.',
      changes: 'Better results in further checks, better instructions for ' + candidate + ', or another model.' };
  }

  const checks = ({ more, first, open, many, single, streak }) => streak || (single ? 'Perhaps none. The same checks, one line each, can be enough' : many ? 'It would take many more good answers to change this result' : open ? 'Nobody can say. It depends on how good the next answers are' : more === null ? 'More checks would not change this' : more === 0 ? 'None to start. Keep checking a few after the switch' : 'About ' + count(round(more)) + (first ? ', if all of them are good enough' : ' more, if they stay as good'));

  // Keep small rates visible, even when a single request saves less than a micro-dollar.
  const short = n => n.toLocaleString('en-US', { maximumSignificantDigits: 5 });
  const unit = micros => '$' + short(micros / 1e6);
  const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 6 });

  function breakEven(item, { perRequest, measured, highest }) {
    const bad = item.checked - item.passed;
    const checks = Number.isInteger(bad) ? count(bad) + ' of ' + plural(item.checked, 'answer') + ' ' + (bad === 1 ? 'was' : 'were') + ' bad.'
      : 'about ' + short(measured.share * 100) + '% of answers were bad after counting repeated questions once.';
    return 'The switch saves ' + unit(perRequest) + ' per request. In the checks, ' + checks
      + (measured ? ' At that rate, the switch pays if one bad answer costs less than ' + unit(measured.limit) + '.' : '')
      + ' At the highest rate the checks still allow (about ' + short(highest.share * 100) + '%), '
      + 'the switch pays if one bad answer costs less than ' + unit(highest.limit) + '.';
  }

  // The report and the live result use exactly the same words. Only the field shows errors.
  function costs(item, input) {
    const result = estimate(item, input);
    if (result?.price === undefined) return { text: '', problem: result?.problem };
    const { price, saving, measured, highest, outcome, perThousand } = result;
    const amount = micros => price && !micros ? 'under $0.000001' : micros < 1e6 ? dollars.format(micros / 1e6) : usd(micros);
    const totals = 'At ' + dollars.format(price + 'E-6') + ' per bad answer, the switch would save ' + amount(saving) + ' this period before mistakes.'
      + ' Bad answers would cost ' + (measured ? amount(measured.cost) + ' at the measured rate and ' : '')
      + amount(highest.cost) + ' at the highest rate the checks allow.';
    const conclusion = outcome === 'pays' ? 'The switch pays even at the highest rate.'
      : outcome === 'loss' ? 'The switch does not pay at the measured rate if all mistakes are extra.'
      : 'At that higher rate, whether the switch pays depends on how many of these mistakes the current model makes too.';
    const point = !price ? 'At zero cost, extra bad answers cannot use up the saving.'
      : 'The saving runs out at about ' + short(perThousand) + ' extra bad ' + (perThousand === 1 ? 'answer' : 'answers') + ' per 1,000 requests.'
        + (perThousand > 1000 ? ' That is more than one per request.' : '');
    return { text: totals + ' ' + conclusion + ' ' + point };
  }

  // The price difference and the range of bad answers describe the same workload.
  function caution(item, limits, days) {
    const checkedLimits = policy.check(limits), { threshold } = checkedLimits, extra = item.cost - item.candidateCost, { current, candidate } = item;
    const decision = engine.decide(item, checkedLimits);
    const { bound: low, high, cheaper, status } = decision;
    if (status === 'Critical failure') return { wait: 'We cannot tell the price of keeping serious mistakes out without checking the current model too.',
      risk: 'A serious mistake has no price here and always blocks the switch.' };
    if (!cheaper) return null;
    if (!item.checked) return { risk: 'Nobody knows yet how many answers of ' + candidate + ' would be bad.' };
    const figures = estimate({ ...item, ...decision });
    // Rounded outwards, so the range never looks narrower than it is.
    const least = Math.floor((1 - high) * 100 + 1e-9), most = Math.ceil((1 - low) * 100 - 1e-9), limit = Math.round((1 - threshold) * 100), ready = status === 'Recommend';
    const money = current + ' cost ' + usd(extra) + ' more ' + (days > 1 ? 'in these ' + count(days) + ' days' : 'on this day') + ' than ' + candidate + ' would have, by the costs in this file.';
    const range = least === most ? 'about ' + most : 'between ' + least + ' and ' + most;
    return { extra, least, most, limit, checked: true,
      wait: money + (ready ? ' This estimate excludes checks and repeated answers.' : decision.reason === 'recent' ? ' No saving counts during a hold.' : ' It is a missed saving only if ' + candidate + ' turns out to be good enough.'),
      risk: 'Of 100 answers of ' + candidate + ', ' + range + ' could be bad. The limit is ' + limit + '.' + (ready ? '' : ' More checks make this range smaller in most cases. A new failure can widen it.'),
      assumption: 'The usage file does not say how often the current model makes mistakes. We count every bad answer as extra. That is the worst case for the candidate.',
      breakEven: figures ? breakEven(item, figures) : '',
      reminder: ready ? '' : 'The decision above still counts. This estimate cannot approve a switch.' };
  }

  return { explain, checks, goal, caution, costs };
})();
if (typeof module !== 'undefined') module.exports = InferExplain;
