// One page for the person who is responsible: what was asked, what was checked, the answer and its limits.
// It is a complete HTML file without scripts or links, so it opens and prints without InferMizer.
const InferDecisionPage = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const watch = () => typeof InferWatch !== 'undefined' ? InferWatch : require('./watch');
  const safe = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const count = n => n.toLocaleString('en-US'), plural = (n, word) => count(n) + ' ' + word + (n === 1 ? '' : 's');
  const day = date => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const shown = 5;
  const style = 'body{font:16px/1.5 system-ui,sans-serif;color:#1f1224;max-width:46rem;overflow-wrap:anywhere;margin:2rem auto;padding:0 1rem}h1{font-size:1.6rem;line-height:1.2}h2{font-size:1.1rem;margin:1.6rem 0 .4rem}'
    + '.answer{border:2px solid #1f1224;border-radius:8px;padding:.8rem 1rem}.answer p{margin:.2rem 0}.answer strong{font-size:1.25rem}table{border-collapse:collapse;width:100%}th,td{text-align:left;vertical-align:top;padding:.35rem .6rem .35rem 0;border-top:1px solid #ccc}th{width:13rem;font-weight:600}'
    + 'blockquote{margin:.2rem 0 .8rem;padding-left:.8rem;border-left:3px solid #ccc;white-space:pre-wrap;overflow-wrap:anywhere}.sign{margin-top:1rem}.sign td{height:2.2rem}small{color:#555}@media print{body{margin:0;max-width:none;font-size:13px}.cases{break-before:page}.case,.signs{break-inside:avoid}}';

  /** An instruction that every request repeats, cut at a line end. It is shown once. */
  function shared(texts) {
    if (texts.length < 2) return '';
    let same = texts[0];
    for (const text of texts) while (!text.startsWith(same)) same = same.slice(0, -1);
    same = same.slice(0, same.lastIndexOf('\n') + 1);
    return same.length > 80 ? same : '';
  }

  /**
   * `item` is the decision, `words` its text, `answers` every counted answer with its `kind`, `date` and `question`, `bad`
   * the rejected answers with their text, serious ones first, `shortest` the fewest further good answers for a yes, and
   * `switched` the switch if there was one. `usd` formats micro-dollars.
   */
  function page({ item, words, answers, bad, doubt = [], switched, assumed, asked = false, shortest = null, kept = 0, earlier = [], returned, today, example = false }, usd, limits = engine.policy) {
    const { current, candidate, task } = item, dates = answers.map(one => one.date), first = dates.reduce((a, b) => a < b ? a : b), last = dates.reduce((a, b) => a > b ? a : b);
    const of = kind => answers.filter(one => one.kind === kind).length, [equal, good, rejected, failed] = ['equal', 'good', 'rejected', 'failed'].map(of), questions = new Set(answers.map(one => one.question)).size;
    const weekly = switched && !switched.back && !asked ? watch().watch({ item, answers, switched, today }, limits) : undefined, late = weekly?.late && day(weekly.since);
    const stands = switched && (switched.back ? 'back' : asked ? 'asked' : weekly.stands);
    const yes = stands ? stands === 'holds' : words.tone === 'go', no = stands ? ['back', 'version', 'cost'].includes(stands) : words.tone === 'stop', serious = Math.max(item.critical, answers.filter(one => one.serious).length), most = Math.ceil((1 - item.bound) * 100 - 1e-9), allowed = Math.round((1 - limits.threshold) * 100);
    const answer = stands ? { holds: 'The switch may go on', closer: late ? 'Nobody has read the answers that were asked for since ' + late + '. Go back if nobody can read now' : weekly?.enough ? 'No more requests may move. More answers are due next week' : 'More answers must be read now', asked: 'One question is open: is it still the same version?', cost: 'Go back to the current model, or correct the costs' }[stands] ?? 'Go back to the current model' : yes ? 'Yes, in small steps' : no ? 'No' : 'Not yet', saving = item.cost - item.candidateCost;
    const row = (name, value) => `<tr><th scope="row">${safe(name)}</th><td>${value}</td></tr>`;
    const since = switched && 'The smaller model has done this task since ' + day(switched.date) + '. ';
    const sign = stands === 'holds' ? since + `You allow it to go on. All requests must go back to the current model after one serious mistake, or if the page or the gateway says so after new answers were read. Somebody has to do that. Only the gateway of InferMizer goes back by itself, and only for the faults that it can see.`
      : stands === 'asked' ? since + 'You allow no further requests to move until somebody has answered the question.'
      : stands === 'closer' ? since + 'You allow no further requests to move. ' + (late ? 'New answers must be read today. If nobody can do that, the requests go back.' : weekly?.enough ? 'New answers must be read next week. If nobody can do that, the requests go back.' : 'New answers must be read within a week. If nobody can do that, the requests go back.') + ' You can also order the way back now.'
      : stands ? since + 'You order the way back. The current model takes over this task again.'
      : yes ? `You allow the smaller model to take over this task in small steps. All requests must go back to the current model after one serious mistake, or if the page or the gateway says so after new answers were read. Somebody has to do that. Only the gateway of InferMizer goes back by itself, and only for the faults that it can see.`
      : no ? `You keep the current model for this task. The smaller model may be tested again after a change, as a new test.`
      : shortest ? `You do not allow a switch now. The current model stays, and the test goes on. At best ${plural(shortest, 'more good answer')} ${shortest === 1 ? 'is' : 'are'} enough. Each bad one adds more.` : 'You do not allow a switch now. The current model stays, and the test may go on.';
    const worse = rejected + failed;
    const why = stands === 'asked' ? safe(words.reason) : switched?.back ? safe(switched.back.text) : stands === 'holds' ? safe(weekly.why) : stands === 'closer' ? safe(weekly.parts[0]) : serious ? `The smaller model made ${plural(serious, 'serious mistake')}. The rule for this test: one is enough for a no.` : !['low', 'uncertain', 'minimum', 'ready'].includes(item.reason) || !stands && !yes && !no && item.status === 'Recommend' ? safe(words.reason)
      : `${count(worse)} of ${count(answers.length)} answers ${worse === 1 ? 'was' : 'were'} worse than today. That can be luck. Allowing for luck, it could be up to ${most} of 100. The rule for this test: a switch needs at most ${allowed} of 100.`;
    const same = shared(bad.slice(0, shown).map(one => one.request));
    const cases = bad.slice(0, shown).map((one, i) => `<div class="case"><p><strong>${i + 1}. ${one.serious ? 'Serious mistake' : 'Worse than the current answer'}</strong></p>`
      + [['Request', one.request.slice(same.length)], ['Current model', one.current], ['Smaller model', one.candidate]].map(([name, text]) => `<small>${name}</small><blockquote>${safe(text)}</blockquote>`).join('') + '</div>').join('');
    const know = [
      'The answer holds for requests like the checked ones. This page cannot show how they were chosen. They should come at random from different days.',
      '“Good” means at least as good as the current answer. If both models made the same mistake, it was not noticed.',
      'The person who read the answers decided what was worse and what was serious.',
      ...(yes ? ['The model can change later under the same name. Somebody must go on reading about 25 new answers a week.'] : []),
      'The rule comes from InferMizer, a prototype. It recommends. A person decides.'];
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safe(task)}: ${answer}</title><style>${style}</style></head><body>
<p><small>${example ? 'Invented example. ' : ''}${safe(day(today))}</small></p>
<h1>Can a smaller AI model do “${safe(task)}”?</h1>
<p>Current model: <strong>${safe(current)}</strong>. Smaller model: <strong>${safe(candidate)}</strong>.</p>
<div class="answer"><p><strong>${answer}</strong></p><p>${why}</p></div>
<h2>What was checked</h2>
<table>
${row('Same requests to both', `${plural(answers.length, 'answer')}${questions < answers.length ? ` to ${plural(questions, 'different question')}. Copies of a question count once in the decision. Added` : ', added'} ${safe(first === last ? 'on ' + day(first) : 'from ' + day(first) + ' to ' + day(last))}`)}
${row('Good', `${count(equal + good)}: ${equal ? `${count(equal)} the same from both models, ` : ''}${count(good)} read by a person and at least as good`)}
${row('Not good', `${count(worse)}: ${count(rejected)} rejected${failed ? `, ${count(failed)} failed a fixed check, because the answer was missing or had a wrong form` : ''}`)}
${row('Fairness', 'The reader did not see which model wrote which answer')}
${row('Serious mistakes', `${count(serious)}. Serious means that harm could follow if somebody used the answer`)}
${row('Cost', saving > 0 ? `${safe(usd(item.cost))} now, ${safe(usd(item.candidateCost))} with the smaller model, for ${plural(item.requests, 'request')}. These numbers were typed in or come from a usage file` : 'The smaller model would not be cheaper')}
${assumed ? row('Version', safe(assumed) + '. The person who read the answers said that the earlier ones, which named no version, came from it too') : ''}
${kept ? row('Replaced later', `${plural(kept, 'answer')} ${kept === 1 ? 'is' : 'are'} no longer in the newest table and still ${kept === 1 ? 'counts' : 'count'}`) : ''}
${returned ? row('Way back', 'The smaller model did this task before and got worse. The answers from before the way back on ' + safe(returned) + ' do not count for another yes') : ''}
${earlier.length ? row('Tested before', safe(earlier.map(one => one.candidate).join(', ')) + '. A further test needs stronger evidence') : ''}
</table>
<h2>What this does not say</h2>
<ul>${know.map(text => `<li>${safe(text)}</li>`).join('')}</ul>
<section class="signs"><h2>What a signature means</h2>
<p>${safe(sign)}</p>
<table class="sign">${row('Where the requests came from', '')}${row('Who read the answers', '')}${yes && !stands ? row('Share of requests to move first', '') : ''}${yes ? row('Who moves the requests back', '') : ''}${row('Decided by, and date', '')}</table></section>
${doubt.length ? `<section class="cases"><h2>Accepted answers with other numbers${doubt.length > shown ? `: ${shown} of ${count(doubt.length)}` : ''}</h2>
<p>The reader accepted these, but their numbers are not the ones of the current answer, or may differ. Look at them before you sign.</p>
${doubt.slice(0, shown).map((one, i) => `<div class="case"><p><strong>${i + 1}. ${safe(one.note)}</strong></p>` + [['Request', one.request], ['Current model', one.current], ['Smaller model', one.candidate]].map(([name, text]) => `<small>${name}</small><blockquote>${safe(text)}</blockquote>`).join('') + '</div>').join('')}</section>` : ''}${bad.length ? `<section class="cases"><h2>Rejected answers${bad.length > shown ? `: ${shown} of ${count(bad.length)}` : ''}</h2>
<p><small>They can hold private text. Share this page only with people who may read them.</small></p>
${same ? `<p><small>Every request began with this instruction</small></p><blockquote>${safe(same.trim())}</blockquote>` : ''}${cases}</section>` : ''}</body></html>
`;
  }
  return { page };
})();
if (typeof module !== 'undefined') module.exports = InferDecisionPage;
