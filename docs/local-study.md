# Local models on 450 office requests

This page has a plan that was written and published before the run, and the result.

## Plan, 31 December 2026, before the run

**Question:** which of three office tasks can a small model on this computer take over, by the normal rule of InferMizer?

**Requests:** 150 each of three tasks. [office.js](../local/office.js) writes every text together with its right answer, so nobody had to label anything. All names, firms and amounts are invented. The file is [office-work.jsonl](../local/tasks/office-work.jsonl), and it is part of this repository. No two requests of a task are equal apart from numbers.

| Task | What the model must return | Critical if wrong |
|---|---|---|
| Invoice amounts | The amount still to pay and the due date | Invoices with a deposit, because an overlooked deposit is paid twice |
| Meeting times | The day and time after all changes | Never |
| Return requests | Refund, exchange, voucher or refuse, from five written rules | Damaged items, because the customer has a right to a refund |

**Models:** the two that are installed on this computer.

- `granite4:micro`, 3.4 billion parameters, a general text model
- `glm-ocr`, a model for reading images. It is a poor choice on purpose: the rule should reject it.

They run one after the other. Both start on the same day, so they share the 5% error allowance equally. A model that is added after this run is a later candidate, and needs the stronger evidence of a later candidate.

**Reference:** the known answers. No large hosted model is called. A real large model would also make mistakes, so this is a stricter comparison than against a model in use.

**Decision:** the normal rule. At least 40 checks, no critical mistake, lower cost, and evidence for at least 90% right answers. Temperature 0, one try for each request, no retry.

**Cost:** electricity at $0.09 per kWh with the measured power of the whole computer, plus $3,000 for the computer over 3 years with 8 busy hours a day. The hosted cost is an **estimate** from the same number of tokens at $3 and $15 per million. Other programs run on this computer, so the power and the times can be too high.

**What will be reported:** every task and model, right answers, critical mistakes, decision, both costs, time and power. One run counts. It is not repeated until it looks better, and the program refuses to overwrite a result.

**Expectation, written down now:** granite4:micro passes at most one of the three tasks. glm-ocr passes none.

## Limits

- The requests come from templates. Real invoices, chats and customers are more varied, so real results will probably be worse.
- Three tasks and one computer show how the rule behaves. They do not rank models.

## Result

One run on 31 December 2026, from 03:07 to 03:16, on an Apple M1 Max with 64 GB.

**No model passed any task.** The expectation was at most one task for granite4:micro and none for glm-ocr, so it held.

| Task | Model | Right answers | Critical mistakes | Supported rate, at least | Decision | Local cost of 1,000 | Hosted estimate |
|---|---|---|---|---|---|---|---|
| Invoice amounts | granite4:micro | 137 of 150 | 0 | 82.0% | More samples needed | $0.0472 | $0.7393 |
| Meeting times | granite4:micro | 143 of 150 | 0 | 88.0% | More samples needed | $0.0363 | $0.5611 |
| Return requests | granite4:micro | 105 of 150 | 1 | 52.8% | Critical failure | $0.0272 | $0.5193 |
| Invoice amounts | glm-ocr:latest | 40 of 150 | 38 | 7.7% | Critical failure | $0.0216 | $0.8696 |
| Meeting times | glm-ocr:latest | 48 of 150 | 0 | 11.7% | Below quality target | $0.0141 | $0.5494 |
| Return requests | glm-ocr:latest | 81 of 150 | 2 | 33.4% | Critical failure | $0.0123 | $0.5124 |

| Model | Time with the power measurement | Median time for one request | Power of the whole computer |
|---|---|---|---|
| granite4:micro | 5.7 minutes | 371 ms | 71 W |
| glm-ocr | 4.0 minutes | 147 ms | 62 W |

Answers, times and power are measured. The hosted cost is an estimate, so the difference in cost is an estimate too.

**What this shows:** granite4:micro was right in 91% of the invoices and 95% of the meetings, and the rule still held it back. Both rates are above the goal of 90%, but 150 checks do not prove them. This may be a good model that has to wait: at the same rate, meeting times would need about 112 more checks, and invoices about 6,800.

**What it does not show:** that the rule was right to wait. That needs far more checks of the same model, and they were not made.

Every answer is in [office-2026-12-31.json](../local/results/office-2026-12-31.json). `node local/study.js --report local/results/office-2026-12-31.json` prints the first table again.

### Looked at after the run

This part was not planned, so it explains the result and does not change it.

- granite4:micro: all 65 wrong answers are really wrong, and none is only a matter of format. In 13 invoices without a deposit it answered 0.00 as the amount to pay. The plan did not call that critical, although such an invoice would stay unpaid. A stricter plan would have rejected the model there.
- granite4:micro: of the 45 wrong return decisions, 31 accepted a return after the time limit, which the rules refuse. The one critical mistake was a damaged chair that it wanted to exchange.
- glm-ocr often wrote the date in another form than the request asked for. Accepting other forms gives 108 or more right invoices instead of 40, and 54 right meetings instead of 48. Of its 38 critical invoice mistakes, 28 had a wrong amount and 10 only a wrong date. It would still pass nothing.
