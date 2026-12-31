// After a switch: what to read, and by when. Whether the yes still holds comes from `afterSwitch` in src/engine.js.
const InferWatch = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const { explain } = typeof InferExplain !== 'undefined' ? InferExplain : require('./explain');
  const perWeek = 25, week = 7;
  const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');

  const wrong = list => list.filter(one => one.kind === 'rejected' || one.kind === 'failed').length;
  const key = one => one.question ?? one;
  // Everything from a table after the switch is new, whatever date somebody wrote beside it.
  // Answers of the table from before that somebody read only after the switch are news too. They form the oldest table.
  const since = (answers, switched) => answers.filter(one => one.batch > switched.batch || one.late).map(one => one.batch > switched.batch ? one : { ...one, batch: switched.batch + 0.5 });
  const before = (answers, switched) => answers.filter(one => one.batch <= switched.batch && !one.late);
  /**
   * The tables since the switch, the oldest first, as { good, bad }. A good answer counts when its question is asked for the
   * first time. A bad one always counts, but once for each question in its table.
   */
  function tables(answers, switched) {
    const known = new Set(before(answers, switched).map(key)), found = new Map();
    for (const one of since(answers, switched).sort((a, b) => a.batch - b.batch)) {
      if (!found.has(one.batch)) found.set(one.batch, { good: new Set(), bad: new Set() });
      const table = found.get(one.batch);
      if (wrong([one])) { table.bad.add(key(one)); table.good.delete(key(one)); } else if (!known.has(key(one)) && !table.bad.has(key(one))) table.good.add(key(one));
      known.add(key(one));
    }
    return [...found.values()].map(({ good, bad }) => ({ good: good.size, bad: bad.size }));
  }
  const falling = (answers, switched, limits = engine.policy) => engine.fallSum(tables(answers, switched), limits);
  // The same sum with every copy of a question, and with higher limits, because copies can share one cause.
  function copied(answers, switched, limits = engine.policy) {
    const found = new Map();
    for (const one of since(answers, switched).sort((a, b) => a.batch - b.batch)) {
      if (!found.has(one.batch)) found.set(one.batch, { good: 0, bad: 0 });
      found.get(one.batch)[wrong([one]) ? 'bad' : 'good']++;
    }
    return engine.fallSum([...found.values()], limits, { doubt: engine.watching.clear, clear: engine.watching.copies });
  }
  /** Did the answers since the switch show a clear fall? The version that they came from does not matter here. */
  const fell = (answers, switched, limits = engine.policy) => falling(answers, switched, limits).sum >= engine.watching.clear || copied(answers, switched, limits).sum >= engine.watching.copies;
  // Answers without a version cannot show that they came from the approved one. A failed call never names one.
  const nameless = (answers, switched) => Boolean(switched.version) && since(answers, switched).some(one => 'version' in one && !one.version && one.kind !== 'failed');
  const stands = (item, answers, switched, limits = engine.policy) => !item.critical && nameless(answers, switched) ? 'version' : engine.afterSwitch(item, switched.version, falling(answers, switched, limits), limits, copied(answers, switched, limits));

  /**
   * `item` is the decision over all checks. `answers` are the counted ones, each with its date, table (`batch`), `kind`
   * and `question`, and the day its table was `opened` if the page knows it. `switched` holds the day, the number of the
   * last table before it, the approved version, the day a `doubt` was first seen and the `last` day on which somebody read. `left` counts the opened answers that nobody has read yet.
   * Returns { state, title, text, stands }: the state is `back`, `cost`, `closer`, `read` or `done`. `parts` are the same
   * words in short paragraphs. `late` is true, and `since` the day from which answers were due, if nobody followed up a doubt
   * for a week. `enough` is true if the next answers are due only next week. `why` is the reason of a switch that may go on.
   */
  function watch(data, limits = engine.policy) {
    return { ...message(data, limits), stands: stands(data.item, data.answers, data.switched, limits) };
  }
  // `parts` are the same words in short paragraphs.
  const say = (state, title, ...parts) => { const list = parts.map(part => part.trim()).filter(Boolean); return { state, title, parts: list, text: list.join(' ') }; };
  // Measured with clusters of 0.3 in evaluation/watch-unseen.js.
  const groups = 'Mistakes that come in groups, for example after one change in the products, ', often = ' more often, in about one of three half years.';
  function message({ item, answers, switched, today, left: unread = 0 }, limits) {
    const { current, candidate } = item, state = stands(item, answers, switched, limits), fresh = since(answers, switched), single = falling(answers, switched, limits), many = copied(answers, switched, limits), copies = state === 'closer' && single.sum < engine.watching.doubt || state === 'back' && single.sum < engine.watching.clear && many.sum >= engine.watching.copies, fall = copies ? many : single;
    const { checked, bad } = tables(answers, switched).reduce((all, table) => ({ checked: all.checked + table.good + table.bad, bad: all.bad + table.bad }), { checked: 0, bad: 0 });
    const seen = checked ? bad + ' of the ' + plural(checked, 'answer') + ' since the switch ' + (bad === 1 ? 'was' : 'were') + ' bad. ' : '';
    const recent = fall.bad + ' of the newest ' + plural(fall.checked, 'answer') + ' ' + (fall.bad === 1 ? 'was' : 'were') + ' bad' + (copies ? ', copies included.' : '.'), stricter = item.status === 'Recommend' ? '' : 'The gateway is stricter: with the same checks it goes back. ';
    if (state === 'version') {
      return { state: 'back', version: true, title: 'Go back to ' + current, text: 'The newest answers come from ' + (item.version && !nameless(answers, switched) ? 'version ' + item.version : 'an unknown version') + ' of ' + candidate + '. The approval was for '
        + (switched.version ? 'version ' + switched.version : 'answers without a version') + '. A new version needs its own approval.' };
    }
    if (state === 'back') {
      // A serious mistake, a disagreement or the end of a model is never put down to chance.
      const clear = !item.critical && item.status !== 'Critical failure' && !copies && fall.sum >= engine.watching.clear;
      return { state: 'back', title: 'Go back to ' + current, text: (clear ? (fall.later ? 'In the earlier tables since the switch, ' + fall.bad + ' of ' + plural(fall.checked, 'answer') + ' were bad.' : recent) + ' That is too many for a model that is right in 95 of 100.' : copies && !item.critical ? recent + ' That is too many, also if they share one cause.' : explain(item, limits).reason)
        + ' The approval from before does not hold any more. Move the requests back first, and look for the cause then.'
        + (clear ? ' In rare cases it is chance: a model that stays right in 95 of 100 gets this message in about 3 of 100 half years. Read a new sample and decide again. ' + groups + 'make this message wrong' + often : '') };
    }
    if (state === 'cost') return { state: 'cost', title: 'Go back to ' + current + ', or correct the costs', text: explain(item, limits).reason + ' So the switch saves nothing now. Check the numbers in step 1. If they are right, move the requests back.' };
    // Weeks count from the switch. A copy of an older question tells nothing new, so it does not fill a week.
    const number = Math.max(0, Math.floor((Date.parse(today) - Date.parse(switched.date)) / 86400000 / week)), old = new Set(answers.filter(one => one.batch <= switched.batch).map(one => one.question)), weeks = Array.from({ length: number + 1 }, () => new Set());
    for (const one of fresh) {
      const at = Math.floor((Date.parse(one.date) - Date.parse(switched.date)) / 86400000 / week);
      if (at >= 0 && at <= number && !old.has(one.question)) weeks[at].add(one.question);
    }
    const until = add(switched.date, (number + 1) * week), left = perWeek - weeks[number].size, missed = weeks.slice(0, -1).filter(questions => questions.size < perWeek).length;
    const waiting = plural(unread, 'opened answer') + (unread === 1 ? ' is' : ' are') + ' still unread', begin = unread ? waiting + '. Start with ' + (unread === 1 ? 'it. ' : 'them. ') : '';
    if (state === 'closer') {
      const { more, most } = engine.watching, enough = weeks[number].size >= perWeek + most, count = Math.max(left, more), chance = recent + ' That can be chance or a fall, and more answers tell which. ' + stricter;
      const good = Math.max(single.end, many.end), end = plural(good, 'good answer') + ' in a row ' + (good === 1 ? 'ends' : 'end') + ' the doubt. ', wrongly = groups + 'cause a wrong “go back”' + often;
      // More answers are due since the doubt was seen and since the newest answer, or its table if that was opened later. After
      // a week with enough answers they are due in the next one.
      const newest = fresh.reduce((day, one) => [day, one.date, one.opened ?? ''].reduce((a, b) => b > a && b <= today ? b : a), switched.date);
      const place = Math.floor((Date.parse(newest) - Date.parse(switched.date)) / 86400000 / week), rested = weeks[place]?.size >= perWeek + most ? add(switched.date, (place + 1) * week) : newest;
      const due = [rested, switched.doubt ?? '', switched.last ?? ''].sort()[2];
      if (Date.parse(today) - Date.parse(due) >= week * 86400000) {
        return { ...say('closer', 'Since ' + due + ' nobody has read the ' + count + ' answers asked for', chance + 'So nobody knows if the switch is still right.',
          'Read ' + count + ' new answers today. If nobody can read now, go back to ' + current + '. Until then no more requests may move. ' + begin + end, wrongly), late: true, since: due };
      }
      return { ...say('closer', enough ? 'Do not move more requests. Read on next week' : 'Read ' + count + ' more answers now', chance + 'Do not move more requests now.',
        (enough ? 'You have read enough for this week. ' : 'Take new requests at random. Read them this week, not next week. If it is a fall, people get more bad answers each day. ') + begin + end,
        'If nobody reads them, the doubt stays, and no more requests may move. If nobody can read within a week, go back to ' + current + '. If a bad answer is expensive, go back now.', wrongly), enough };
    }
    const gaps = missed ? (number === 1 ? 'The week before' : missed + ' of the ' + number + ' weeks before') + ' had fewer than ' + perWeek + ' new questions, so a fall can stay hidden for longer. ' : '';
    const quiet = 'The approval still holds. ' + stricter, why = (checked ? seen : 'Nobody has read new answers since the switch. ') + quiet;
    const due = 'The next ' + perWeek + ' are due after ' + until + '.', calm = (...text) => ({ ...say(...text), why: why.trim() });
    if (left <= 0 && unread) return calm('read', waiting, seen + quiet, 'You have the ' + perWeek + ' answers of this week. Read ' + (unread === 1 ? 'it' : 'them') + ' too. If you stop early, a fall shows later. ' + gaps, due);
    if (left <= 0) return calm('done', 'Read for this week', seen + quiet, gaps, due);
    return calm('read', 'Read ' + plural(left, 'more answer') + ' by ' + until, seen + (checked ? quiet : ''), begin + 'Take requests of this week at random and get both answers. ' + gaps,
      'With ' + perWeek + ' a week, and the further answers that this page asks for at a doubt, a fall to 85% good answers typically shows in the second week.');
  }
  /** The words of the decision after a switch. “Keep the current model” would speak as if nothing had moved. */
  function after(words, shown, { current }) {
    if (['back', 'cost', 'closer'].includes(shown.state)) return { ...words, tone: shown.state === 'closer' ? 'wait' : 'stop', decision: shown.title, reason: shown.text, changes: '' };
    return { ...words, tone: 'go', decision: 'The switch may go on', ...(shown.why && { reason: shown.why }), changes: 'A serious mistake, or clearly worse answers. Then go back to ' + current + '.' };
  }
  return { watch, stands, fell, tables, falling, after, perWeek };
})();
if (typeof module !== 'undefined') module.exports = InferWatch;
