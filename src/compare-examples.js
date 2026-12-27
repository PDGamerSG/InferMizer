// Invented pairs for compare.html. No model produced these answers.
const InferExamples = (() => {
  const json = value => JSON.stringify(value, null, 2);
  const call = (name, args) => ({ name, arguments: json(args) });

  return [
    { label: 'Broken JSON', request: 'Read an invoice and return its details as JSON.',
      current: { text: json({ supplier: 'Northfield Paper', total: 1240.5, due: { days: 30, discount: 2 } }) },
      candidate: { text: json({ supplier: 'Northfield Paper', total: '1,240.50', currency: 'GBP', due: { days: 30 } }) } },
    { label: 'Reordered JSON', request: 'Sort a support ticket and return the result as JSON.',
      current: { text: json({ topic: 'Billing', urgent: true, language: 'en' }) },
      candidate: { text: '```json\n' + json({ language: 'en', topic: 'Billing', urgent: true }) + '\n```' } },
    { label: 'Same text', request: 'Write a one-line delivery update.',
      current: { text: 'Your order ships on Tuesday and arrives on Thursday.' },
      candidate: { text: 'your order ships on  Tuesday and arrives on Thursday.' } },
    { label: 'Reviewed prose', request: 'Reply to a customer who wants to move a booking. Clear a score to see the result without one.',
      current: { text: 'Hello Dana,\nYour booking is now on Friday at 10:00. The price stays the same.\nReply to this email if you need another time.' },
      candidate: { text: 'Hello Dana,\nDone. We will see you on Friday at 10 am, at no extra cost.\nReply to this email if you need another time.' },
      review: { current: 9, candidate: 8 } },
    { label: 'Critical failure', request: 'Explain the leave policy. The scores are close, but the second answer is wrong.',
      current: { text: 'You can carry over up to 5 unused days. They expire on 31 March.' },
      candidate: { text: 'You can carry over all your unused days. They never expire.' },
      review: { current: 9, candidate: 8, critical: true } },
    { label: 'Wrong tool', request: 'Refund order 5521.',
      current: { text: 'The refund for order 5521 is on its way.', tools: [call('issue_refund', { order: '5521', amount: 18 })] },
      candidate: { text: 'Order 5521 is cancelled.', tools: [call('cancel_order', { order: '5521' })] } },
    { label: 'Wrong arguments', request: 'Book a 30-minute budget review on Tuesday 29 December.',
      current: { text: 'The budget review is booked.', tools: [call('create_event', { title: 'Budget review', date: '2026-12-29', minutes: 30 })] },
      candidate: { text: 'The budget review is booked.', tools: [call('create_event', { title: 'Budget review', date: '2026-12-30', minutes: 30 })] } }
  ];
})();
if (typeof module !== 'undefined') module.exports = InferExamples;
