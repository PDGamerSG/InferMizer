// After a switch: what to read, and by when. Whether the yes still holds comes from `afterSwitch` in src/engine.js.
const InferWatch = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const { explain } = typeof InferExplain !== 'undefined' ? InferExplain : require('./explain');
  const perWeek = 25, week = 7;
  const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');

  const wrong = list => list.filter(one => one.kind === 'rejected' || one.kind === 'failed').length;
  // How often a model that is right in 95% of answers makes at least so many mistakes. Under one in 1,000 is a clear fall.
  const rare = 0.001;
  function steady({ checked, bad }) {
    let part = 0.95 ** checked, sum = 0;
    for (let i = 0; i < bad; i++) { sum += part; part *= (checked - i) / (i + 1) * 0.05 / 0.95; }
    return 1 - sum;
  }
  const key = one => one.question ?? one;
  // Everything from a table after the switch is new, whatever date somebody wrote beside it.
  // Answers of the table from before that somebody read only after the switch are news too. They form the oldest table.
  const since = (answers, switched) => answers.filter(one => one.batch > switched.batch || one.late).map(one => one.batch > switched.batch ? one : { ...one, batch: switched.batch + 0.5 });
  const before = (answers, switched) => answers.filter(one => one.batch <= switched.batch && !one.late);
  /**
   * The worst share of bad answers since the switch. It looks at the newest table, the two newest and so on, as soon as they
   * have 50 answers together, and at all tables. Looking at one group only would let a bad answer move the group and so
   * hide older bad ones. A good answer counts when its question is asked for the first time. A bad one always counts, but
   * once for each question. Returns { checked, bad, more }: `more` good answers in a row bring every group back to the goal.
   */
  function newest(answers, switched, { threshold } = engine.policy) {
    const known = new Set(before(answers, switched).map(key)), tables = new Map();
    for (const one of since(answers, switched).sort((a, b) => a.batch - b.batch)) {
      if (!tables.has(one.batch)) tables.set(one.batch, { good: new Set(), bad: new Set() });
      if (wrong([one])) tables.get(one.batch).bad.add(key(one)); else if (!known.has(key(one))) tables.get(one.batch).good.add(key(one));
      known.add(key(one));
    }
    const good = new Set(), bad = new Set(), list = [...tables.values()].reverse();
    let worst = { checked: 0, bad: 0 }, more = 0;
    for (const [i, table] of list.entries()) {
      for (const one of table.bad) { bad.add(one); good.delete(one); }
      for (const one of table.good) if (!bad.has(one)) good.add(one);
      const checked = good.size + bad.size, needed = Math.ceil(bad.size / (1 - threshold) - 1e-9), whole = i === list.length - 1;
      if (whole || checked >= 50 || needed > 50) more = Math.max(more, needed - checked);
      if ((whole || checked >= 50) && (!worst.checked || bad.size * worst.checked >= worst.bad * checked)) worst = { checked, bad: bad.size };
    }
    return { ...worst, more };
  }
  // Answers without a version cannot show that they came from the approved one. A failed call never names one.
  const nameless = (answers, switched) => Boolean(switched.version) && since(answers, switched).some(one => 'version' in one && !one.version && one.kind !== 'failed');
  const stands = (item, answers, switched, limits = engine.policy) => !item.critical && nameless(answers, switched) ? 'version' : engine.afterSwitch(item, switched.version, newest(answers, switched, limits), limits);

  /**
   * `item` is the decision over all checks. `answers` are the counted ones, each with its date, table (`batch`), `kind`
   * and `question`. `switched` holds the day, the number of the last table before it and the approved version.
   * Returns { state, title, text, stands }: the state is `back`, `cost`, `closer`, `less`, `read` or `done`.
   */
  function watch(data, limits = engine.policy) {
    return { ...message(data, limits), stands: stands(data.item, data.answers, data.switched, limits) };
  }
  function message({ item, answers, switched, today }, limits) {
    const { current, candidate, hold } = item, state = stands(item, answers, switched, limits), fresh = since(answers, switched), all = newest(fresh.map(one => ({ ...one, batch: switched.batch + 1 })).concat(before(answers, switched)), switched, limits), { bad } = all;
    const seen = all.checked ? bad + ' of the ' + plural(all.checked, 'answer') + ' since the switch ' + (bad === 1 ? 'was' : 'were') + ' bad. ' : '';
    if (state === 'version') {
      return { state: 'back', version: true, title: 'Go back to ' + current, text: 'The newest answers come from ' + (item.version && !nameless(answers, switched) ? 'version ' + item.version : 'an unknown version') + ' of ' + candidate + '. The approval was for '
        + (switched.version ? 'version ' + switched.version : 'answers without a version') + '. A new version needs its own approval.' };
    }
    if (state === 'back') {
      const reason = hold ? hold.bad + ' of the newest ' + hold.checked + ' answers were bad, and your goal allows ' + hold.allowed + '.' : explain(item, limits).reason;
      // A serious mistake, a disagreement or the end of a model is never put down to chance.
      const quality = !item.critical && item.status !== 'Critical failure' && (hold ?? (item.checked && item.high < limits.threshold ? { checked: item.checked, bad: Math.floor(item.checked - item.passed) } : undefined));
      return { state: 'back', title: 'Go back to ' + current, text: reason + ' The approval from before does not hold any more. Move the requests back first, and look for the cause then.'
        + (!quality ? '' : steady(quality) >= rare ? ' This is a safe step, not a verdict. A model that stays right in 95% of answers gets this message by chance in about one of six half years. Read a new sample and decide again.'
          : ' This is hardly chance. A model that stays right in 95% of answers makes so many mistakes in fewer than one of 1,000 such samples.') };
    }
    if (state === 'cost') return { state: 'cost', title: 'Go back to ' + current + ', or correct the costs', text: explain(item, limits).reason + ' So the switch saves nothing now. Check the numbers in step 1. If they are right, move the requests back.' };
    // Weeks count from the switch. A copy of an older question tells nothing new, so it does not fill a week.
    const number = Math.max(0, Math.floor((Date.parse(today) - Date.parse(switched.date)) / 86400000 / week)), old = new Set(answers.filter(one => one.batch <= switched.batch).map(one => one.question)), weeks = Array.from({ length: number + 1 }, () => new Set());
    for (const one of fresh) {
      const at = Math.floor((Date.parse(one.date) - Date.parse(switched.date)) / 86400000 / week);
      if (at >= 0 && at <= number && !old.has(one.question)) weeks[at].add(one.question);
    }
    const until = add(switched.date, (number + 1) * week), left = perWeek - weeks[number].size, missed = weeks.slice(0, -1).filter(questions => questions.size < perWeek).length;
    if (state === 'closer') {
      const group = newest(answers, switched, limits);
      return { state: 'closer', title: 'Look closer', text: group.bad + ' of the newest ' + group.checked + ' answers were bad. That is more than your goal allows, but it can be chance. Do not move more requests now. Read '
        + Math.max(left, perWeek) + ' new answers in the next days. This warning ends after ' + plural(group.more, 'more good answer') + ' in a row. If a bad answer is expensive, go back to ' + current + ' now.' };
    }
    const gaps = missed ? (number === 1 ? 'The week before' : missed + ' of the ' + number + ' weeks before') + ' had fewer than ' + perWeek + ' new questions, so a fall can stay hidden for longer. ' : '';
    const needed = state === 'less' ? engine.fewest(item, limits) : null;
    const quiet = state === 'less' ? 'Your goal allows ' + Math.round((1 - limits.threshold) * 100) + ' of 100, so the switch may go on. It is less certain than at the start, because there are few answers. ' + (needed ? plural(needed, 'more good answer') + ' in a row would make it as certain again. ' : '') + 'The gateway is stricter: with the same checks it goes back. ' : '';
    // `parts` are the same words in short paragraphs.
    const say = (state, title, ...parts) => { const list = parts.map(part => part.trim()).filter(Boolean); return { state, title, parts: list, text: list.join(' ') }; };
    if (left <= 0) return say(state === 'less' ? 'less' : 'done', 'Read for this week', seen + (quiet || 'The approval still holds. '), gaps, 'The next ' + perWeek + ' are due after ' + until + '.');
    return say('read', 'Read ' + plural(left, 'more answer') + ' by ' + until, seen + quiet, 'Take requests of this week at random and get both answers. ' + gaps,
      'With ' + perWeek + ' a week, a fall to 85% good answers shows within four weeks in about 9 of 10 cases. With 10 a week it shows in about 1 of 7.');
  }
  /** The words of the decision after a switch. “Keep the current model” would speak as if nothing had moved. */
  function after(words, shown, { current }) {
    if (['back', 'cost', 'closer'].includes(shown.state)) return { ...words, tone: shown.state === 'closer' ? 'wait' : 'stop', decision: shown.title, reason: shown.text, changes: '' };
    const less = shown.stands === 'less';
    return { ...words, tone: less ? 'wait' : 'go', decision: 'The switch may go on' + (less ? ', with less certainty' : ''), changes: 'A serious mistake, or clearly worse answers. Then go back to ' + current + '.' };
  }
  return { watch, stands, newest, after, perWeek };
})();
if (typeof module !== 'undefined') module.exports = InferWatch;
