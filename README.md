# InferMizer

InferMizer helps teams decide when a smaller language model can handle an employee's recurring task. It compares the cost of the same workload on two models and requires evidence of acceptable quality before recommending a switch.

> **InferMizer is a prototype.** Do not let it approve a real switch by itself. Reviews on 31 December 2026 found faults that could approve a model wrongly, and not all of them are fixed. Read answers yourself, and let a person decide.

Try it at [infermizer.pallabdas.me](https://infermizer.pallabdas.me), or open [app.html](app.html) from the local checkout in a browser. The workspace runs without a build, server or credentials. It starts with simulated data. Open a workload to inspect the evidence, then open the Savings plan view to estimate costs under different rollout and retry rates. The workspace never changes live traffic.

- [Walk through a 300-case demo](docs/demo.md) with independent expected answers.
- [Compare six approval rules](docs/benchmark.md) and reproduce the results, including how many checks they need.
- [Compare approaches to model selection](docs/market.md) and review the remaining product gaps.
- [Test a model on your own computer](local/README.md): its quality, speed, power and cost.
- [Fetch usage from a vendor](connectors/README.md) as the CSV file that the workspace opens.
- [Store data for several teams](server/README.md) in Postgres, with an optional Neo4j graph. Members open a private link instead of using a password, and have roles. This part needs installed packages.
- [Replay recorded requests](replay/README.md) to compare several models without changing live traffic. A preflight finds requests that a new model refuses.
- [Run the local gateway](gateway/README.md) to compare models on real requests and switch one task gradually, with automatic rollback. [Read alerts](gateway/README.md#alerts) on this computer or send them to a webhook.
- [Set up the gateway](setup.html) with a form that writes its config file and lists the commands to start it.
- Watch the gateway work with invented models on the [live page](live.html), served by the [demo server](hosted/README.md).
- [Read stored answers](pairs.html) from both models side by side, and compare their speed and cost.
- [Set a rubric for each task and grade written answers](judge/README.md), then [check the judge](judge.html) against your own labels for each rubric.
- [Score local paired results](evaluation/README.md) or [convert usage into daily costs](proxy/README.md). The optional proxy requires separate credentials for live API traffic.

Run `npm test` with Node.js 22 or newer. No dependency installation is required.

## What is measured and what is not

| Claim | Kind | Evidence |
|---|---|---|
| A small local model got 44 of 48 tickets right at 93% lower cost, and was rejected for two critical mistakes | **Measured** answers, time and power. The tickets are invented, and the cost of the hosted model is estimated | [Local test](local/README.md#a-real-result) |
| Two small local models tried three office tasks with 150 requests each, and none was approved. One was right in 95% of the meeting requests and still needs more checks | **Measured** answers, time and power, with a plan published before the run. The requests are invented | [Local study](docs/local-study.md#result) |
| Replaying 48 recorded requests took 19 seconds and sent nothing twice after a restart | **Measured** on the same local model, with invented requests | [Replay](replay/README.md#a-real-run) |
| The gateway works with a hosted provider | **Measured** with one provider, Sarvam, on invented tasks | [Gateway guide](gateway/README.md#test-an-indian-language-model) |
| The approval rule lets a model that is right 88% of the time through in 0.9% of cases | **Calculated**, and checked by simulation | [Benchmark](docs/benchmark.md) |
| Comparing several candidates stays under 5% wrong approvals | **Calculated** for independent errors, **simulated** for shared ones, for candidates added later and for near copies of a question | [Benchmark](docs/benchmark.md#choosing-among-several-candidates) |
| A warning about falling quality comes in 0.21% of runs of a good model | **Simulated** | [Gateway alerts](gateway/README.md#alerts) |
| Savings in the workspace, on the landing page and in the live demo | **Invented** sample data, except the real test above | [Samples](src/sample.js) |
| Savings of a real switch in a company | **Not measured yet** | [Roadmap](docs/roadmap.md#not-proven-yet) |
| Results of the rule on real models | **Not run yet.** The plan was fixed before the data was opened | [Plan](docs/coderoute-plan.md) |

## From spend to a switch

1. Open a usage CSV in the workspace. The workloads with the most spend and no checks appear under "What to do next".
2. Open one of them and choose **Set up the gateway for this task**. The setup page opens with the task and both models filled in.
3. Collect copies of real requests. Grade written answers with the judge.
4. Choose **Add checks** in the workspace and open the checks file from the judge (`--checks`, or **Download checks** on its page). It has one line for each check. The checks join your usage and the spend stays as it is. Several files add up, in any order. A critical failure always counts.
5. When the workload is ready, start the switch with the last command on the setup page.

## Usage data

Use aggregate daily records with this exact CSV header. Costs are total USD per row for the same workload, with up to six decimal places. Supply one preselected, compatible smaller model per employee, task, current model and date. Each employee label must be unique across teams. Use pseudonyms and keep company data in the ignored local-data directory.

```csv
date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical
2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0
```

**Daily totals never approve a switch.** They show spend, and they can reject or block. Totals cannot show near copies, repeated questions, ungraded answers or the order in which candidates were tested. For an approval, add the [checks file](src/checks.md).

Checked counts are independent quality assessments of the candidate. Passed and critical failures are disjoint subsets of checked cases. Use zeroes when quality is unknown. Reports group by employee, team, task and model pair, anchored to the latest date in the input. The period filter changes the spend that you see. The evidence always comes from all days. The importer accepts single-line fields, 1–80 character labels, up to 50,000 rows and 8 MiB.

The workspace warns when a vendor stops one of your models or sends its requests to another one. The [list](src/retirements.js) covers OpenAI and Google. It is copied by hand from their pages, so check the linked page before you act on a date.

The estimated `candidate_usd` usually assumes equal token counts. When you add checks with at least 20 compared requests, the workspace replaces it with the measured cost, which includes longer answers and reasoning. A file from a comparison of several models has one more column, `compared`, with their number. A file from the judge can also have `version`, the version of the candidate that answered. Only the newest version counts.

Savings count only if the candidate costs less, also after its failed share is answered again by the current model, has zero critical failures, at least 40 checks and evidence for a pass rate of 90% or higher. The evidence rule is a 95% confidence range that stays valid however often you look at the results. A workload is "below quality target" only when the whole range lies under the target. Otherwise it needs more samples. The [evaluation guide](evaluation/README.md) explains the rule. This is a screening rule. Biased or correlated samples can still mislead. Treat the estimate as potential savings on the recorded workload, before additional evaluation costs.
