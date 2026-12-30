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

Not run yet.
