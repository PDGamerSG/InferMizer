// After a switch: has the yes stopped being true, and what should somebody read this week?
// It decides nothing. The status comes from src/engine.js, as everywhere.
const InferWatch = (() => {
  const engine = typeof InferEngine !== 'undefined' ? InferEngine : require('./engine');
  const { explain } = typeof InferExplain !== 'undefined' ? InferExplain : require('./explain');
  const perWeek = 25, week = 7;
  const add = (date, days) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);

  /**
   * `item` is the decision over all checks, `dates` the day of each check, `switched` the day of the switch.
   * Returns { state, title, text }. `back` means return to the larger model, `read` means answers are due.
   */
  function watch({ item, dates, switched, today }, limits = engine.policy) {
    const { current, candidate } = item, words = explain(item, limits);
    // A fall can show before all checks together say so, because the good ones from before the switch hide it.
    const { hold } = item, stopped = ['Critical failure', 'Below quality target', 'Recent failures', 'Totals disagree', 'Model ending'].includes(item.status);
    if (stopped || hold) {
      const reason = stopped && item.status !== 'Recent failures' ? words.reason : hold.bad + ' of the newest ' + hold.checked + ' answers were bad, and your goal allows ' + hold.allowed + '.';
      return { state: 'back', title: 'Go back to ' + current, text: reason + ' The yes from before does not hold any more. Move the requests back first, and look for the cause then.' };
    }
    // Weeks count from the switch. The checks that led to it do not count for the first week.
    const number = Math.floor((Date.parse(today) - Date.parse(switched)) / 86400000 / week), from = add(switched, number * week), until = add(from, week);
    const inWeek = start => dates.filter(date => date > start && date <= add(start, week)).length;
    const done = inWeek(from), missed = number > 0 && inWeek(add(from, -week)) < perWeek, left = perWeek - done;
    if (left <= 0) return { state: 'done', title: 'This week is done', text: done + ' new answers read. No sign that ' + candidate + ' got worse. The next ones are due after ' + until + '.' };
    return { state: 'read', title: 'Read ' + left + ' more answer' + (left === 1 ? '' : 's') + ' by ' + until,
      text: 'Take requests of this week at random and get both answers. ' + (missed ? 'Last week had fewer than ' + perWeek + ', so a fall can stay hidden for longer. ' : '')
        + 'With ' + perWeek + ' a week, a fall to 85% good answers shows within four weeks in about 9 of 10 cases. With 10 a week it shows in about 1 of 7.' };
  }
  return { watch, perWeek };
})();
if (typeof module !== 'undefined') module.exports = InferWatch;
