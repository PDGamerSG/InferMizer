// Invented answer pairs in the format of the gateway's pairs.jsonl, with invented times and costs.
const InferPairsSample = (() => {
  const written = typeof InferJudgeSample !== 'undefined' ? InferJudgeSample : require('./judge-sample');
  // A fixed spread from 0 to 1, so the sample is the same on every visit.
  const spread = (i, salt) => {
    const value = Math.imul(i * 31 + salt * 7919 + 1, 2654435761);
    return ((value ^ value >>> 15) >>> 0) % 1000 / 1000;
  };
  // Most answers are close to the typical time and a few are much slower.
  const time = (i, salt, typical) => Math.round(typical * (0.75 + 0.5 * spread(i, salt) + (spread(i, salt + 5) > 0.93 ? 1.6 : 0)));
  const failed = error => ({ text: '', error, milliseconds: null, costMicros: null });

  const tickets = [
    ['I was charged twice for March.', 'billing', 'high'], ['How do I add a colleague to our plan?', 'account', 'low'],
    ['The export button does nothing.', 'bug', 'normal'], ['Please cancel my subscription today.', 'billing', 'normal'],
    ['The app closes when I open settings.', 'bug', 'high'], ['Can I change my sign-in email?', 'account', 'normal']
  ];
  function ticket(i) {
    const [message, team, priority] = tickets[i % tickets.length], json = value => JSON.stringify(value, null, 2);
    const candidate = i % 19 === 7 ? failed('Timed out') : { milliseconds: time(i, 2, 430), costMicros: 210 + i,
      text: i % 13 === 4 ? json({ team, priority, urgent: priority === 'high' }) : i % 11 === 6 ? json({ team, priority: priority === 'high' ? 'normal' : 'high' })
        : i % 17 === 9 ? 'This looks like a ' + team + ' question with ' + priority + ' priority.' : JSON.stringify({ priority, team }) };
    return { task: 'Ticket routing', candidateModel: 'Small', messages: [{ role: 'system', content: 'Route the ticket. Reply with JSON that has the keys team and priority.' },
      { role: 'user', content: 'Ticket ' + (7200 + i) + ': ' + message }], current: { text: json({ team, priority }), milliseconds: time(i, 1, 850), costMicros: 2400 + i * 3 }, candidate };
  }

  function order(i) {
    const id = String(5520 + i), call = (name, value) => [{ name, arguments: JSON.stringify(value) }];
    return { task: 'Order changes', candidateModel: 'Medium', messages: [{ role: 'user', content: 'Change the delivery of order ' + id + ' to Friday.' }],
      current: { text: '', tools: call('change_delivery', { order: id, day: 'Friday' }), milliseconds: time(i, 3, 1200), costMicros: 4100 },
      candidate: { text: i === 5 ? 'Which address should I use?' : '', tools: i === 5 ? [] : call('change_delivery', { day: i === 2 ? 'Thursday' : 'Friday', order: id }), milliseconds: time(i, 4, 900), costMicros: 1500 } };
  }

  // Replies stay without grades, as the gateway stores them. Notes show a file that a judge has graded.
  function prose(pair, i) {
    const reply = pair.task === 'Refund replies', { judge, review, ...rest } = pair;
    return { ...rest, ...(reply ? {} : { judge, review }), candidateModel: reply ? 'Small' : 'Medium',
      current: { ...pair.current, milliseconds: time(i, 6, reply ? 2300 : 1700) },
      candidate: { ...pair.candidate, costMicros: reply ? pair.candidate.costMicros : 3600 + i, milliseconds: time(i, 7, reply ? 1150 : 1690) } };
  }

  function pairs() {
    const all = [...written.pairs().map(prose), ...Array.from({ length: 60 }, (_, i) => ticket(i)), ...Array.from({ length: 8 }, (_, i) => order(i))];
    // Mix the tasks, as in real traffic.
    return all.map((pair, i) => [(i * 45 + 20) % all.length, pair]).sort((a, b) => a[0] - b[0]).map(([, pair], i) => ({ ...pair, id: 'sample-' + (i + 1),
      date: '2026-12-' + (21 + Math.floor(i / all.length * 7)), employee: 'Sample user', team: 'Support', currentModel: 'Large' }));
  }
  return { pairs };
})();
if (typeof module !== 'undefined') module.exports = InferPairsSample;
