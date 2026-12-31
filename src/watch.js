// After a switch: what to read, and by when. Whether the yes still holds comes from `afterSwitch` in src/engine.js.
const InferWatch = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const { explain } = typeof InferExplain !== 'undefined' ? InferExplain : require('./explain');
  const perWeek = 25, week = 7;
  const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
  const plural = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's');

  const wrong = list => list.filter(one => one.kind === 'rejected' || one.kind === 'failed').length;
  // Everything from a table after the switch is new, whatever date somebody wrote beside it.
  const since = (answers, switched) => answers.filter(one => one.batch > switched.batch);
  /** The newest whole tables with 50 answers or more, or all of them if there are fewer. */
  function newest(answers, switched) {
    const fresh = since(answers, switched), tables = [...new Set(fresh.map(one => one.batch))].sort((a, b) => b - a);
    let group = [];
    for (const table of tables) if (group.length < 50) group = group.concat(fresh.filter(one => one.batch === table));
    return { checked: group.length, bad: wrong(group) };
  }
  const stands = (item, answers, switched, limits = engine.policy) => engine.afterSwitch(item, switched.version, newest(answers, switched), limits);

  /**
   * `item` is the decision over all checks. `answers` are the counted ones, each with its date, table (`batch`), `kind`
   * and `question`. `switched` holds the day, the number of the last table before it and the approved version.
   * Returns { state, title, text }: `back`, `closer`, `less`, `read` or `done`.
   */
  function watch({ item, answers, switched, today }, limits = engine.policy) {
    const { current, candidate, hold } = item, state = stands(item, answers, switched, limits), fresh = since(answers, switched), bad = wrong(fresh);
    const seen = fresh.length ? bad + ' of the ' + plural(fresh.length, 'answer') + ' since the switch ' + (bad === 1 ? 'was' : 'were') + ' bad. ' : '';
    if (state === 'version') {
      return { state: 'back', title: 'Go back to ' + current, text: 'The newest answers come from ' + (item.version ? 'version ' + item.version : 'an unknown version') + ' of ' + candidate + '. The approval was for '
        + (switched.version ? 'version ' + switched.version : 'answers without a version') + '. A new version needs its own approval.' };
    }
    if (state === 'back') {
      const reason = hold ? hold.bad + ' of the newest ' + hold.checked + ' answers were bad, and your goal allows ' + hold.allowed + '.' : explain(item, limits).reason;
      return { state: 'back', title: 'Go back to ' + current, text: reason + ' The approval from before does not hold any more. Move the requests back first, and look for the cause then.' };
    }
    // Weeks count from the switch. A copy of an older question tells nothing new, so it does not fill a week.
    const number = Math.max(0, Math.floor((Date.parse(today) - Date.parse(switched.date)) / 86400000 / week)), before = new Set(answers.filter(one => one.batch <= switched.batch).map(one => one.question)), weeks = Array.from({ length: number + 1 }, () => new Set());
    for (const one of fresh) {
      const at = Math.floor((Date.parse(one.date) - Date.parse(switched.date)) / 86400000 / week);
      if (at >= 0 && at <= number && !before.has(one.question)) weeks[at].add(one.question);
    }
    const until = add(switched.date, (number + 1) * week), left = perWeek - weeks[number].size, missed = weeks.slice(0, -1).filter(questions => questions.size < perWeek).length;
    if (state === 'closer') {
      const group = newest(answers, switched);
      return { state: 'closer', title: 'Look closer', text: group.bad + ' of the newest ' + group.checked + ' answers were bad. That is more than your goal allows, but it can be chance. Do not move more requests now. Read '
        + Math.max(left, perWeek) + ' more new answers in the next days, or go back to ' + current + ' if a bad answer is expensive.' };
    }
    const gaps = missed ? missed + ' of the ' + plural(number, 'week') + ' before had fewer than ' + perWeek + ' new questions, so a fall can stay hidden for longer. ' : '';
    const needed = state === 'less' ? engine.fewest(item, limits) : null;
    const quiet = state === 'less' ? 'Your goal allows ' + Math.round((1 - limits.threshold) * 100) + ' of 100, so the switch may go on. It is less certain than at the start, because there are few answers. ' + (needed ? plural(needed, 'more good answer') + ' in a row would make it as certain again. ' : '') : '';
    // `parts` are the same words in short paragraphs.
    const say = (state, title, ...parts) => { const list = parts.map(part => part.trim()).filter(Boolean); return { state, title, parts: list, text: list.join(' ') }; };
    if (left <= 0) return say(state === 'less' ? 'less' : 'done', 'Read for this week', seen + (quiet || 'The approval still holds. '), gaps, 'The next ' + perWeek + ' are due after ' + until + '.');
    return say('read', 'Read ' + plural(left, 'more answer') + ' by ' + until, seen + quiet, 'Take requests of this week at random and get both answers. ' + gaps,
      'With ' + perWeek + ' a week, a fall to 85% good answers shows within four weeks in about 9 of 10 cases. With 10 a week it shows in about 1 of 7.');
  }
  return { watch, stands, newest, perWeek };
})();
if (typeof module !== 'undefined') module.exports = InferWatch;
