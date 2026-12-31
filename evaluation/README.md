# Offline paired evaluation

Use this scorer for tasks with a single correct structured answer, such as ticket routing, field extraction or normalized tool arguments. It reads existing results locally, never sends prompts, never runs tools and makes no model calls. Node.js 22 or later is sufficient.

## Run from the repository root

```sh
node evaluation/score.js --demo --checks checks.jsonl > evaluation.csv
node evaluation/score.js --demo --report
node --test evaluation/*.test.js
```

Open `evaluation.csv` in the dashboard, then add `checks.jsonl` with **Add checks**. The CSV holds daily totals for the spend and never approves a switch. The [checks file](../src/checks.md) has one line per check. The synthetic demo has three workloads of 100 requests each, costing $2.50 per workload on the current model and $0.50 on the candidate. Ticket routing passes 99 checks and qualifies for $2.00 in projected savings. Invoice extraction passes 90, which supports only 78.7%, so it is withheld and needs more samples. Account changes passes 99 but fails one critical case and is withheld. These are constructed examples, not measured model performance.

## Use local paired results

Keep sensitive data outside the repository or in the ignored `local-data/` directory. Feed the scorer one JSON object per line on standard input. The following example contains a single checked request.

```json
{"id":"c-1","date":"2026-12-01","employee":"u17","team":"Ops","task":"Route ticket","current":"Large","candidate":"Small","cost_usd":"0.025","candidate_usd":"0.005","critical":true,"expected":{"queue":"billing"},"current_result":{"queue":"billing"},"candidate_result":{"queue":"billing"}}
```

```sh
node evaluation/score.js --checks local-data/checks.jsonl < local-data/pairs.jsonl > evaluation.csv
node evaluation/score.js --report < local-data/pairs.jsonl
```

- Add the request as `prompt` or `messages` if you can. Only its hash is written. Without it, the checks file cannot notice near copies and repeated questions.
- Use a unique opaque ID for each independent example. Label the correct answer and criticality before inspecting either model. Run both models on the same inputs and tool state. Include failed requests with explicit failure objects that cannot match the expected answer.
- Supply a UTC calendar date and nonempty metadata up to 80 characters. A person belongs to one team. Use pseudonyms or employee IDs. Both outputs include the grouping labels, including employee, team and task. Avoid personal details or request text in labels.
- Specify actual or consistently estimated USD cost per request as a nonnegative decimal string with up to six decimal places. For each day, employee, task and current model, use a single distinct candidate. Run alternatives separately to avoid counting baseline spend twice.
- Enter the expected and observed results as parsed JSON values. Object keys may be reordered. Arrays are ordered and types must match. Encode exact monetary values and large identifiers as strings. Free-form writing needs a separate calibrated rubric and human review.
- CSV describes only the evaluated workload. Every paired input adds one request and one check. Avoid extrapolating synthetic or hand-selected samples to organization-wide savings. Invalid records abort the batch before the first row is printed.

## Review the evidence

`--report` outputs a JSON summary for each daily workload. Neither output includes raw examples, outputs or request IDs. Results are compared to the independent answer key, so two identical mistakes count as a shared failure.

One file can hold several candidates if each has its own days. With one file for each candidate, open all of their checks files in the workspace. A candidate that you leave out is not counted, and the rule is then too easy on the others.

| Current answer | Candidate answer | Count |
| --- | --- | --- |
| Correct | Correct | `bothPass` |
| Incorrect | Correct | `gains` |
| Correct | Incorrect | `regressions` |
| Incorrect | Incorrect | `bothFail` |

Candidate passes equal `bothPass + gains`. A candidate miss on any example marked critical increases the critical failure count, even when the current model also misses it.

The [dashboard policy](../src/engine.js) requires lower cost, at least 40 checks, zero critical failures and a 95% confidence range whose lower end reaches 90%. This range holds across all looks. With a true pass rate of 88%, the rule approves within 500 checks in 0.9% of cases, against 2.8% for Wilson. At 95%, the median cost is 171 checks against 99. [Reproduce these results and compare six rules](../docs/benchmark.md).

The CSV still carries only the candidate's quality totals. In `--report`, each daily row also has a `parity` object. It pools **all days** for the same employee, team, task and model pair. Each day repeats that result. Do not add it across days.

- `checked` counts pairs. `delta` is the allowed loss, 0.05 by default.
- `low` is the 95% lower bound for candidate accuracy minus current accuracy. Multiply by 100 for percentage points.
- `logWealth` is the natural log of the evidence. `approved` means the evidence reached 20 at the pooled count. Counts alone cannot tell whether an earlier prefix passed.
- Parity tests quality alone. Even two models that always fail together can pass it. Check absolute quality, cost and critical misses separately. Review every regression before switching.

Choose the margin in advance. For another margin, call `InferParity.assess(counts, delta)` in a plain script or `require('./src/parity').assess(counts, delta)` from the root. Supply the four count fields above or a list of differences (+1, −1 or 0). With no disagreements, margins of 2, 5 and 10 percentage points need 224, 88 and 43 pairs respectively.

Repeated prompts, correlated sessions and selection of the best result from many trials can make uncertainty estimates misleading. Keep examples representative of actual usage and test rare critical cases separately. Re-evaluate after changing the task, model version, prompt or tools.

## Test on real models

[The plan](../docs/coderoute-plan.md) for a public set of 2,000 coding requests was fixed before the data was opened. Run it with `node evaluation/coderoute.js FOLDER`.

## Replay recorded questions

Use one JSON line per question and model. Use opaque question IDs. Include every model on the same set of questions within each task. The reader rejects duplicates and missing results. Keep the input private. Output includes task and model names.

```jsonl
{"task":"Routing","question":1,"model":"Large","score":1,"cost_usd":0.025}
{"task":"Routing","question":1,"model":"Small","score":0.8,"cost_usd":0.005}
```

```sh
node evaluation/replay.js local-data/results.jsonl --cut 0.5
```

Use a numeric score from 0 to 1 and a nonnegative numeric price in USD. A score at or above the cut passes. The default cut is 0.5. Choose it before reading results. Task, model and question labels can have up to 160 characters. A question ID can also be a safe integer.

For each task, the cheaper model by total cost becomes the candidate. Equal costs produce no pair. The [same six rules](../docs/benchmark.md) see 1,000 shuffled orders with seed 20261231. Each order draws up to 500 distinct questions. The full file sets the truth, even when it has more than 500 questions. A rule that needs more checks than the file provides cannot approve.

The JSON gives each rule's truth label and approval share. `badApproval` and `missedGood` are shares of orders. `median` and `p90` include orders with no approval. `savingUSD` averages the full task's cost difference across orders, counting zero for a bad or missed switch. It excludes evaluation costs. Alternatives can overlap, so do not sum their savings.

The reader streams one file and keeps question IDs, pass flags and cost totals in memory. Public questions do not represent a company's own traffic. A replay describes those questions only.

### Convert files from LLMRouterBench

Status — **not tried on the real archive yet**. The converter follows the [README result file structure](https://github.com/ynulihao/LLMRouterBench#data). Give it one local file per model and split. Use the documented directory layout.

```sh
node evaluation/replay.js --convert local-data/bench/math/test/Large/1.json local-data/bench/math/test/Small/1.json > local-data/results.jsonl
```

The converter streams files one at a time. It uses dataset/split as the task and the parent folder as the model. Each item in the top-level `records` array supplies `index`, `score` and `cost`. Confirm that the same index means the same question across files and that cost is in USD. It drops prompts and answers. If conversion fails, discard any partial output.

## Basis for the checks

- [OpenAI evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices) covers representative task-specific examples, edge cases, expert labeling and calibration with human feedback.
- [OpenAI model selection](https://developers.openai.com/api/docs/guides/model-selection) discusses selecting models for frequent, bounded tasks. Actual savings and suitability must be measured locally.
- [NIST confidence intervals for proportions](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm) describes the Wilson interval used for trends and the warning about false passes. [Judge approval](../docs/benchmark.md#checking-a-judge-as-labels-arrive) allows repeated looks.
- [Howard and others, Time-uniform, nonparametric, nonasymptotic confidence sequences](https://arxiv.org/abs/1810.08240) describes the family of ranges used for approval.
- [NIST paired binary outcomes](https://www.itl.nist.gov/div898/software/dataplot/refman1/auxillar/mcnemar.htm) explains discordant pairs and independence assumptions.
- [Paired non-inferiority, sections 2.2–2.4](https://arxiv.org/pdf/2611.29416#page=6) gives the argument for testing a loss margin across repeated looks.
