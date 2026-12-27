# Offline paired evaluation

Use this scorer for tasks with a single correct structured answer, such as ticket routing, field extraction or normalized tool arguments. It reads existing results locally, never sends prompts, never runs tools and makes no model calls. Node.js 22 or later is sufficient.

## Run from the repository root

```sh
node evaluation/score.js --demo > evaluation.csv
node evaluation/score.js --demo --report
node --test evaluation/score.test.js
```

Import `evaluation.csv` in the dashboard. The synthetic demo has three workloads of 100 requests each, costing $2.50 per workload on the current model and $0.50 on the candidate. Ticket routing passes 99 checks and qualifies for $2.00 in projected savings. Invoice extraction passes 90 and falls below the quality target. Account changes passes 99 but fails one critical case and is withheld. These are constructed examples, not measured model performance.

## Use local paired results

Keep sensitive data outside the repository or in the ignored `local-data/` directory. Feed the scorer one JSON object per line on standard input. The following example contains a single checked request.

```json
{"id":"c-1","date":"2026-12-01","employee":"u17","team":"Ops","task":"Route ticket","current":"Large","candidate":"Small","cost_usd":"0.025","candidate_usd":"0.005","critical":true,"expected":{"queue":"billing"},"current_result":{"queue":"billing"},"candidate_result":{"queue":"billing"}}
```

```sh
node evaluation/score.js < local-data/pairs.jsonl > evaluation.csv
node evaluation/score.js --report < local-data/pairs.jsonl
```

- Use a unique opaque ID for each independent example. Label the correct answer and criticality before inspecting either model. Run both models on the same inputs and tool state. Include failed requests with explicit failure objects that cannot match the expected answer.
- Supply a UTC calendar date and nonempty metadata up to 80 characters. A person belongs to one team. Use pseudonyms or employee IDs. Both outputs include the grouping labels, including employee, team and task. Avoid personal details or request text in labels.
- Specify actual or consistently estimated USD cost per request as a nonnegative decimal string with up to six decimal places. For each day, employee, task and current model, use a single distinct candidate. Run alternatives separately to avoid counting baseline spend twice.
- Enter the expected and observed results as parsed JSON values. Object keys may be reordered. Arrays are ordered and types must match. Encode exact monetary values and large identifiers as strings. Free-form writing needs a separate calibrated rubric and human review.
- CSV describes only the evaluated workload. Every paired input adds one request and one check. Avoid extrapolating synthetic or hand-selected samples to organization-wide savings. Invalid records abort the batch before the first row is printed.

## Review the evidence

`--report` outputs a JSON summary for each daily workload. Neither output includes raw examples, outputs or request IDs. Results are compared to the independent answer key, so two identical mistakes count as a shared failure.

| Current answer | Candidate answer | Count |
| --- | --- | --- |
| Correct | Correct | `bothPass` |
| Incorrect | Correct | `gains` |
| Correct | Incorrect | `regressions` |
| Incorrect | Incorrect | `bothFail` |

Candidate passes equal `bothPass + gains`. A candidate miss on any example marked critical increases the critical failure count, even when the current model also misses it.

The [dashboard policy](../src/engine.js) requires lower cost, at least 40 checked requests, zero critical failures and a 95% confidence range for candidate accuracy whose lower end is at least 90%. Teams look at results again and again while checks arrive, and an ordinary interval is wrong more often with every look. This range (a beta-binomial confidence sequence) holds for all looks together. By calculation, a candidate that is right 88% of the time is approved within 500 checks in 0.9% of cases, against 2.8% with a Wilson interval. The price is more checks: a median of 171 instead of 99 for a candidate that is right 95% of the time. The thresholds are product choices. The CSV carries absolute candidate performance only. A recommendation cannot establish parity with the current model. For example, 99 passes out of 100 can meet the threshold while introducing a new omission. Check the paired report and investigate regressions before switching. Choose an acceptable loss margin for each task in advance and validate it on independent held-out examples.

Repeated prompts, correlated sessions and selection of the best result from many trials can make uncertainty estimates misleading. Keep examples representative of actual usage and test rare critical cases separately. Re-evaluate after changing the task, model version, prompt or tools.

## Basis for the checks

- [OpenAI evaluation best practices](https://developers.openai.com/api/docs/guides/evaluation-best-practices) covers representative task-specific examples, edge cases, expert labeling and calibration with human feedback.
- [OpenAI model selection](https://developers.openai.com/api/docs/guides/model-selection) discusses selecting models for frequent, bounded tasks. Actual savings and suitability must be measured locally.
- [NIST confidence intervals for proportions](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm) describes the Wilson interval used for trends and for labels.
- [Howard and others, Time-uniform, nonparametric, nonasymptotic confidence sequences](https://arxiv.org/abs/1810.08240) describes the family of ranges used for approval.
- [NIST paired binary outcomes](https://www.itl.nist.gov/div898/software/dataplot/refman1/auxillar/mcnemar.htm) explains discordant pairs and independence assumptions. The report displays counts only and runs no hypothesis test.
