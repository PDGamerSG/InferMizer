// One page for the person who is responsible: what was asked, what was checked, the answer and its limits.
// It is a complete HTML file without scripts or links, so it opens and prints without InferMizer.
const InferDecisionPage = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const safe = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const count = n => n.toLocaleString('en-US'), plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');
  const day = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const shown = 5;
  const style = 'body{font:16px/1.5 system-ui,sans-serif;color:#1f1224;max-width:46rem;margin:2rem auto;padding:0 1rem}h1{font-size:1.6rem;line-height:1.2}h2{font-size:1.1rem;margin:1.6rem 0 .4rem}'
    + '.answer{border:2px solid #1f1224;border-radius:8px;padding:.8rem 1rem}.answer p{margin:.2rem 0}.answer strong{font-size:1.25rem}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.35rem .6rem .35rem 0;border-top:1px solid #ccc}th{width:13rem;font-weight:600}'
    + 'blockquote{margin:.2rem 0 .8rem;padding-left:.8rem;border-left:3px solid #ccc;white-space:pre-wrap;overflow-wrap:anywhere}.sign{margin-top:1rem}.sign td{height:2.2rem}small{color:#555}@media print{body{margin:0;max-width:none}.case{break-inside:avoid}}';

  /**
   * `item` is the decision, `words` its text, `read` and `settled` how each answer was checked, `dates` when, and
   * `bad` the rejected answers, serious ones first. `usd` formats micro-dollars.
   */
  function page({ item, words, read, settled, dates, bad, kept = 0, earlier = [], today, example = false }, usd, limits = engine.policy) {
    const { current, candidate, task } = item, [first, last] = [dates.reduce((a, b) => a < b ? a : b), dates.reduce((a, b) => a > b ? a : b)];
    const yes = words.tone === 'go', no = words.tone === 'stop', checked = item.checked, goal = Math.round(limits.threshold * 100), serious = bad.filter(one => one.serious).length;
    const answer = yes ? 'Yes, in small steps' : no ? 'No' : 'Not yet', most = Math.ceil((1 - item.bound) * 100 - 1e-9);
    const row = (name, value) => `<tr><th scope="row">${safe(name)}</th><td>${value}</td></tr>`;
    const cases = bad.slice(0, shown).map((one, i) => `<div class="case"><p><strong>${i + 1}. ${one.serious ? 'Serious mistake' : 'Worse than today'}</strong></p>`
      + [['Request', one.request], [current, one.current], [candidate, one.candidate]].map(([name, text]) => `<small>${safe(name)}</small><blockquote>${safe(text)}</blockquote>`).join('') + '</div>').join('');
    const money = item.cost > item.candidateCost ? `${safe(usd(item.cost))} with ${safe(current)} and ${safe(usd(item.candidateCost))} with ${safe(candidate)}, for ${plural(item.requests, 'request')}. Somebody entered these costs or took them from a usage file.`
      + (yes ? '' : ' There is no saving as long as the answer is not yes.') : `${safe(candidate)} would not be cheaper.`;
    const know = [
      `The answer is about requests like the checked ones. It is only as good as their choice. They must come at random from different days.`,
      `“Good” means at least as good as the answer of ${current}. If ${current} was wrong too, an equal answer still counts as good.`,
      ...(checked ? [`${plural(checked, 'answer')} cannot show every rare mistake. By these checks, up to ${most} of 100 answers could be bad.`] : []),
      'One group of people read the answers. Another group could judge some of them differently.',
      ...(yes ? ['The model can change later under the same name. Somebody must go on reading about 25 new answers a week.'] : []),
      'The rule comes from InferMizer, a prototype. It gives a recommendation. A person decides.'];
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safe(task)}: ${safe(answer)}</title><style>${style}</style></head><body>
<p><small>${example ? 'Invented example. ' : ''}Written on ${safe(day(today))}. This page can hold private text.</small></p>
<h1>Can ${safe(candidate)} do “${safe(task)}” in place of ${safe(current)}?</h1>
<div class="answer"><p><strong>${answer}</strong></p><p>${safe(words.reason)}</p><p>${no && item.critical ? 'One serious mistake is enough for a no, whatever else is right.' : safe(words.changes)}</p></div>
<h2>What was checked</h2>
<table>
${row('Answers', `${plural(checked, 'different request')}, each answered by both models`)}
${row('Read by a person', `${count(read)}. The reader did not see which model wrote which answer`)}
${row('Not read', `${count(settled)}. Both answers were equal, or one was missing`)}
${row('Good enough', `${safe(engine.showCount(item.passed))} of ${count(checked)}. The goal is strong evidence for ${goal} of 100`)}
${row('Serious mistakes', count(serious || item.critical))}
${row('Added', safe(first === last ? day(first) : day(first) + ' to ' + day(last)))}
${row('Cost', money)}
${kept ? row('Replaced later', `${plural(kept, 'answer')} are no longer in the newest table. They still count`) : ''}
${earlier.length ? row('Tried before', safe(earlier.map(one => one.candidate).join(', ')) + '. A further try needs stronger evidence') : ''}
</table>
<h2>What this does not say</h2>
<ul>${know.map(text => `<li>${safe(text)}</li>`).join('')}</ul>
<h2>Decision of the responsible person</h2>
<table class="sign">${row('Decision', '')}${row('Name', '')}${row('Date', '')}</table>
<h2>${bad.length ? `Rejected answers: ${bad.length > shown ? `${shown} of ` : ''}${count(bad.length)}` : 'No rejected answers'}</h2>
${cases}</body></html>
`;
  }
  return { page };
})();
if (typeof module !== 'undefined') module.exports = InferDecisionPage;
