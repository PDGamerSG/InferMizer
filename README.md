# InferMizer

InferMizer helps teams decide when a smaller language model can handle an employee's recurring task. It compares the cost of the same workload on two models and requires evidence of acceptable quality before recommending a switch.

Open [app.html](app.html) from the local checkout in a browser. The workspace runs without a build, server or credentials. It starts with simulated data. Open a workload to inspect the evidence, then open the Savings plan view to estimate costs under different rollout and retry rates. The workspace never changes live traffic.

- [Walk through a 300-case demo](docs/demo.md) with independent expected answers.
- [Compare six approval rules](docs/benchmark.md) and reproduce the results, including how many checks they need.
- [Compare approaches to model selection](docs/market.md) and review the remaining product gaps.
- [Test a model on your own computer](local/README.md): its quality, speed, power and cost.
- [Fetch usage from a vendor](connectors/README.md) as the CSV file that the workspace opens.
- [Store data for several teams](server/README.md) in Postgres, with an optional Neo4j graph. Members open a private link instead of using a password, and have roles. This part needs installed packages.
- [Run the local gateway](gateway/README.md) to compare models on real requests and switch one task gradually, with automatic rollback.
- [Set up the gateway](setup.html) with a form that writes its config file and lists the commands to start it.
- Watch the gateway work with invented models on the [live page](live.html), served by the [demo server](hosted/README.md).
- [Read stored answers](pairs.html) from both models side by side, and compare their speed and cost.
- [Grade written answers with a judge](judge/README.md), then [check the judge](judge.html) against your own labels.
- [Score local paired results](evaluation/README.md) or [convert usage into daily costs](proxy/README.md). The optional proxy requires separate credentials for live API traffic.

Run `npm test` with Node.js 22 or newer. No dependency installation is required.

## Usage data

Use aggregate daily records with this exact CSV header. Costs are total USD per row for the same workload, with up to six decimal places. Supply one preselected, compatible smaller model per employee, task, current model and date. Each employee label must be unique across teams. Use pseudonyms and keep company data in the ignored local-data directory.

```csv
date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical
2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0
```

Checked counts are independent quality assessments of the candidate. Passed and critical failures are disjoint subsets of checked cases. Use zeroes when quality is unknown. Reports group by employee, team, task and model pair, anchored to the latest date in the input. The importer accepts single-line fields, 1–80 character labels, up to 50,000 rows and 8 MiB.

Savings count only if the candidate costs less, has zero critical failures, at least 40 checks and evidence for a pass rate of 90% or higher. The evidence rule is a 95% confidence range that stays valid however often you look at the results. A workload is "below quality target" only when the whole range lies under the target. Otherwise it needs more samples. The [evaluation guide](evaluation/README.md) explains the rule. This is a screening rule. Biased or correlated samples can still mislead. Treat the estimate as potential savings on the recorded workload, before additional evaluation costs.
