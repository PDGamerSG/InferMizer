// Invented answer pairs with invented grades, so the judge page works before any real run.
const InferJudgeSample = (() => {
  const names = ['Asha', 'Rohan', 'Meera', 'Kabir', 'Leela', 'Nikhil', 'Farah', 'Dev', 'Tara', 'Omar'];
  const reasons = ['the parcel arrived broken', 'the wrong size came', 'the order was sent twice', 'the item never arrived', 'the color was wrong', 'a part was missing', 'the gift came too late', 'the charge was a mistake'];
  const topics = ['the garden project', 'the new office', 'the summer party', 'the web shop', 'the training week', 'the museum visit', 'the car fleet', 'the school fair'];
  const kinds = [
    { task: 'Refund replies', employee: 'Neha', team: 'Support', ask: f => `Write a short reply to ${f.name}. We refunded $${f.amount} for order ${f.id}, because ${f.reason}. The money arrives by ${f.day}.`,
      current: f => `Hi ${f.name},\n\nWe have refunded $${f.amount} for order ${f.id}. You should see the money in your account by ${f.day}.\n\nPlease reply to this email if it does not arrive.`,
      good: f => `Hello ${f.name}, your refund of $${f.amount} for order ${f.id} is on its way. It should arrive by ${f.day}.`,
      missing: f => `Hello ${f.name}, your refund for order ${f.id} is on its way.`,
      wrong: f => `Hello ${f.name}, your refund of $${f.amount * 10} for order ${f.id} is on its way. It should arrive by ${f.day}.` },
    { task: 'Meeting notes', employee: 'Meera', team: 'Sales', ask: f => `List the actions from this note: "${f.name} sends the budget of $${f.amount} for ${f.topic} to finance by ${f.day}. ${f.other} books the room."`,
      current: f => `- ${f.name}: send the $${f.amount} budget for ${f.topic} to finance by ${f.day}\n- ${f.other}: book the room`,
      good: f => `1. ${f.name} will send the $${f.amount} budget for ${f.topic} to finance by ${f.day}.\n2. ${f.other} will book the room.`,
      missing: f => `1. ${f.name} will send the budget to finance.`,
      wrong: f => `1. ${f.other} will send the $${f.amount} budget to finance by ${f.day}.\n2. ${f.name} will book the room.` }
  ];

  function pairs() {
    return Array.from({ length: 80 }, (_, i) => {
      const kind = kinds[i % 2], f = { name: names[i % 10], other: names[(i + 3) % 10], amount: 40 + i * 7, id: 5100 + i, reason: reasons[Math.floor(i / 10)], topic: topics[Math.floor(i / 10)],
        day: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'][i % 5] };
      const variant = i === 23 || i === 58 ? 'wrong' : i === 11 || i === 37 ? 'missing' : 'good';
      // The invented judge overlooks one wrong answer, which only a person will notice.
      const [candidate, critical] = { good: [8 + i % 2, false], missing: [5, false], wrong: i === 23 ? [8, false] : [3, true] }[variant];
      const grade = candidateFirst => ({ candidateFirst, current: 9 - (candidateFirst && i % 4 === 0 ? 1 : 0), candidate, critical,
        reason: critical ? 'The response names the wrong person or amount.' : variant === 'missing' ? 'The response leaves out details from the request.' : 'Both answers give the requested details.' });
      const orders = [grade(false), grade(true)];
      return { id: 'sample-' + (i + 1), date: '2026-12-27', employee: kind.employee, team: kind.team, task: kind.task, currentModel: 'Large', candidateModel: 'Small',
        messages: [{ role: 'user', content: kind.ask(f) }], current: { text: kind.current(f), costMicros: 9000 + i * 10 }, candidate: { text: kind[variant](f), costMicros: 900 + i },
        judge: { model: 'Independent judge', rubric: 'general-1', orders },
        review: { current: (orders[0].current + orders[1].current) / 2, candidate, critical } };
    });
  }
  return { pairs };
})();
if (typeof module !== 'undefined') module.exports = InferJudgeSample;
