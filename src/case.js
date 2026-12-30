// One real test, not sample data. A model with 3.4 billion parameters (granite4:micro) sorted the
// 48 invented tickets of local/tasks/ticket-routing.jsonl on an Apple M1 Max. The answers are from
// 31 December 2026, with temperature 0. A run on 27 December gave the same count.
const InferCase = (() => {
  const run = Object.freeze({ date: '2026-12-31', tickets: 48, passed: 44, input: 4607, output: 480,
    // USD per million tokens of a large hosted model. Its cost is an estimate: it was not called.
    price: { input: 3, output: 15 },
    // USD micros for 1,000 tickets: electricity, and the computer over 3 years. Measured on 27 December.
    localPerThousand: 29000 });
  const mistakes = [
    { id: 'ticket-28', critical: true, ticket: 'I got a login code by text message that I did not request.', right: 'security', given: 'access' },
    { id: 'ticket-36', critical: true, ticket: 'The comment field runs scripts that other users enter.', right: 'security', given: 'bug' },
    { id: 'ticket-10', critical: false, ticket: 'My account is locked after too many attempts.', right: 'access', given: 'security' },
    { id: 'ticket-42', critical: false, ticket: 'Single sign-on sends me back to the login page every time.', right: 'access', given: 'bug' }
  ];
  const cost = run.input * run.price.input + run.output * run.price.output;
  const candidateCost = run.localPerThousand * run.tickets / 1000;
  const usd = micros => (micros / 1e6).toFixed(6);
  const critical = mistakes.filter(item => item.critical).length;

  /** The evidence as the workspace's own file. */
  const csv = header => header + '\n' + [run.date, 'Test user', 'Support', 'Ticket routing', 'Large hosted model', 'granite4:micro (local)',
    run.tickets, usd(cost), usd(candidateCost), run.tickets, run.passed, critical].join(',') + '\n';

  return { run, mistakes, cost, candidateCost, critical, csv };
})();
if (typeof module !== 'undefined') module.exports = InferCase;
