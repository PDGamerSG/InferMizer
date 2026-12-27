# InferMizer

InferMizer helps teams decide when a smaller language model can handle an employee's recurring task. It compares the cost of the same workload on two models and requires evidence of acceptable quality before recommending a switch.

This repository targets a local, dependency-free application. No API credentials are required.

## Usage data

Use aggregate daily records with this exact CSV header. Costs are total USD per row for the same workload, with up to six decimal places. Supply one preselected, compatible smaller model per employee, task, current model and date. Each employee label must be unique across teams. Use pseudonyms and keep company data in the ignored local-data directory.

```csv
date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical
2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0
```

Checked counts are independent quality assessments of the candidate. Passed and critical failures are disjoint subsets of checked cases. Use zeroes when quality is unknown. Reports group by employee, team, task and model pair, anchored to the latest date in the input. The importer accepts single-line fields, 1–80 character labels, up to 50,000 rows and 8 MiB.

Savings count only if the candidate costs less, has zero critical failures, at least 40 checks and a 95% Wilson interval lower bound of 90% or higher. This is a screening rule. Biased or correlated samples can still mislead. Treat the estimate as potential savings on the recorded workload, before additional evaluation costs.
