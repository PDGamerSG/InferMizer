# InferMizer

InferMizer helps teams decide when a smaller language model can handle an employee's recurring task. It compares the cost of the same workload on two models and requires evidence of acceptable quality before recommending a switch.

> **InferMizer is a prototype.** Do not let it approve a real switch by itself. Reviews on 31 December 2026 found more than 100 faults. Many of them could approve a model wrongly or lose a serious mistake. The known ones are repaired or their code was taken out, except those listed as [found and still open](#what-it-cannot-do). No company has used it for a real switch yet. Read answers yourself, and let a person decide. See [what it cannot do](#what-it-cannot-do).

**New here? Open [First decision](start.html).** It answers one question for one task: can a smaller model do it? You type what the task costs, open a table with answers from both models, read at least 40 of them, and see the decision with its reason and the next step. It also writes one page for the person who signs, and after a switch it says what to read each week and when to go back. It needs no account, no key and no other tool.

Try it at [infermizer.pallabdas.me](https://infermizer.pallabdas.me), or open [app.html](app.html) from the local checkout in a browser. The workspace runs without a build, server or credentials. It starts with simulated data. Open a workload to inspect the evidence, then open the Savings plan view to estimate costs under different rollout and retry rates. The workspace never changes live traffic.

Under **Waiting and risk**, see how much one bad answer could cost before the switch stops saving money. The usage file gives no error rate for the current model, so the estimate counts every bad answer as extra. Enter a cost in US dollars to see it in the readiness report for that task while the page stays open.

- [Walk through a 300-case demo](docs/demo.md) with independent expected answers.
- [Compare six approval rules](docs/benchmark.md) and reproduce the results, including how many checks they need.
- [Compare approaches to model selection](docs/market.md) and review the remaining product gaps.
- [Test a model on your own computer](local/README.md): its quality, speed, power and cost.
- [Fetch usage from a provider](connectors/README.md) as the CSV file that the workspace opens.
- [Store data for several teams](server/README.md) in Postgres, with an optional Neo4j graph. Members open a private link instead of using a password, and have roles. This part needs installed packages.
- [Replay recorded requests](replay/README.md) to compare several models without changing live traffic. A preflight finds requests that a new model refuses.
- [Run the local gateway](gateway/README.md) to compare models on real requests and switch one task gradually, with automatic rollback. [Read alerts](gateway/README.md#alerts) on this computer or send them to a webhook.
- [Set up the gateway](setup.html) with a form that writes its config file and lists the commands to start it.
- Watch the gateway work with invented models on the [live page](live.html), served by the [demo server](hosted/README.md).
- [Read stored answers](pairs.html) from both models side by side, and compare their speed and cost.
- [Set a rubric for each task and grade written answers](judge/README.md), then [check the judge](judge.html) against your own labels for each rubric.
- [Score local paired results](evaluation/README.md) or [convert usage into daily costs](proxy/README.md). The optional proxy requires separate credentials for live API traffic.

Run `npm test` with Node.js 22 or newer. No dependency installation is required.

## Which part do you need?

| You have | Use | You get |
|---|---|---|
| One task and answers that a person can read | [First decision](start.html) | A decision for that task |
| Answers with one correct result, such as a queue or a number | [Offline scorer](evaluation/README.md) | A checks file without reading |
| Too many written answers to read | [Judge](judge/README.md), checked against your labels | A checks file, with fewer answers to read |
| Requests, but no answers of the smaller model | [Replay](replay/README.md) | Answer pairs for the first or third line |
| Live traffic, and a decision to try a switch | [Gateway](gateway/README.md) | A switch in small steps that goes back by itself |
| Spend of many people and tasks | [Workspace](app.html) | The tasks that are worth checking first |

Seven words that the guides use:

- **Task:** one kind of work, such as refund replies. A **workload** is one task of one person with one pair of models.
- **Candidate:** the smaller model that may take over from the current one.
- **Serious mistake:** an answer that could cause harm if someone used it, such as a wrong amount. One blocks the switch. In files it is called `critical`, and the status is `Critical failure`.
- **Pair:** one request with the answers of both models.
- **Label:** what a person says about a pair: one answer is better, or both are about the same.
- **Grade:** what a judge model says about a pair.
- **Check:** a pair with a result, good or bad. The checks file has one line for each and no text of the answers.

## What is measured and what is not

| Claim | Kind | Evidence |
|---|---|---|
| A small local model got 44 of 48 tickets right at 93% lower cost, and was rejected for two serious mistakes | **Measured** answers, time and power. The tickets are invented, and the cost of the hosted model is estimated | [Local test](local/README.md#a-real-result) |
| Two small local models tried three office tasks with 150 requests each, and none was approved. One was right in 95% of the meeting requests and still needs more checks | **Measured** answers, time and power, with a plan published before the run. The requests are invented | [Local study](docs/local-study.md#result) |
| Replaying 48 recorded requests took 19 seconds and sent nothing twice after a restart | **Measured** on the same local model, with invented requests | [Replay](replay/README.md#a-real-run) |
| On the page First decision, a small local model was rejected for return requests: 105 of 150 right and one serious mistake. 14 answers had to be read before the page said no | **Measured** answers. The requests are invented, and known right answers stand in for today's model | [First case](docs/first-case.md) |
| The gateway works with a hosted provider | **Measured** with one provider, Sarvam, on invented tasks | [Gateway guide](gateway/README.md#test-an-indian-language-model) |
| The approval rule lets a model that is right 88% of the time through in 0.9% of cases | **Calculated**, and checked by simulation | [Benchmark](docs/benchmark.md) |
| Comparing several candidates stays under 5% wrong approvals | **Calculated** for independent errors, **simulated** for shared ones, for candidates added later and for near copies of a question | [Benchmark](docs/benchmark.md#choosing-among-several-candidates) |
| A warning about falling quality comes in 0.21% of runs of a good model | **Simulated** | [Gateway alerts](gateway/README.md#alerts) |
| Savings in the workspace, on the landing page and in the live demo | **Invented** sample data, except the real test above | [Samples](src/sample.js) |
| Savings of a real switch in a company | **Not measured yet** | [Roadmap](docs/roadmap.md#not-proven-yet) |
| Results of the rule on real models | **Not run yet.** The plan was fixed before the data was opened | [Plan](docs/coderoute-plan.md) |

## What it cannot do

**Found and still open**
- First decision does not point out numbers that differ between two answers. Compare every amount yourself.
- The example on that page replaces your answers without asking. Save them first. Smaller points about its use on a phone are open too.

**Evidence**
- It cannot tell if your checks represent real use. Take requests at random, from different people and days.
- Near copies are found only if they differ in numbers, spaces or capitals. The same question in other words counts again. So does an answer whose request text is missing from the file.
- First decision points out numbers that differ between two answers. It misses number words ("ten"), other units (5 kg and 5 g), rare currencies and two numbers that changed places. It can also name a number that does not matter.
- After a switch, step 5 expects independent mistakes. Mistakes in groups send a good model back in about one of three half years. After a way back, only answers to new questions count for another yes. So a task that always gets the same questions cannot get one under the same model name. In a simulation, a 90% model got a wrong second yes in 1.7% of runs.
- A daily total cannot show the order inside a day. A fall inside one day shows at the end of that day.
- The 5% limit for wrong approvals holds for one task of one person. In a simulated team of ten people with one task and a model just under the goal, someone got a wrong approval in about 20% of runs (`node evaluation/repeats.js`). More tasks add to this.
- A judge that agrees with 30 of your labels can still be wrong on rare cases.
- A small team cannot prove "9 of 10 good" with a few checks. Without any bad answer it takes 40, and no method can do it with fewer than 29. With one bad answer in 20 it takes more than 100. See [how few checks can be enough](docs/benchmark.md#how-few-checks-can-be-enough).
- A good model waits sometimes. With 20 checks a day, one that is right 95% of the time was on hold in about 1% of looks. A second candidate or a new version needs more checks than the first.

**Files**
- A checks file that was cut or changed by accident is refused. Nothing stops a person who changes it on purpose.
- Added checks stay in the page only. Opening another usage file or the sample data removes them, and the page says so.
- The gateway cannot notice that the end of its log was cut. A power loss was not tested. [More limits of the gateway](gateway/README.md#files).
- A program with the admin token can send totals to the gateway, and good ones can still approve a switch there.
- The team storage keeps daily totals only, so it never approves.

**Not tried yet**
- A real switch in a company, a provider's invoice, a month of real traffic, and most providers. See the [roadmap](docs/roadmap.md#not-proven-yet).

## From spend to a switch

1. Open a usage CSV in the workspace. The workloads with the most spend and no checks appear under "What to do next".
2. Open one of them and choose **Set up the gateway for this task**. The setup page opens with the task and both models filled in.
3. Collect copies of real requests. Grade written answers with the judge.
4. Choose **Add checks** in the workspace and open the checks file from the judge (`--checks`, or **Download checks** on its page). It has one line for each check. The checks join your usage and the spend stays as it is. Several files add up, in any order. A serious mistake always counts.
5. When the workload is ready, start the switch with the last command on the setup page.

Without the gateway, follow the checklist that [First decision](start.html) shows after a yes.

## Usage data

Use aggregate daily records with this exact CSV header. Costs are total USD per row for the same workload, with up to six decimal places. Supply one preselected, compatible smaller model per employee, task, current model and date. Each employee label must be unique across teams. Use pseudonyms and keep company data in the ignored local-data directory.

```csv
date,employee,team,task,current,candidate,requests,cost_usd,candidate_usd,checked,passed,critical
2026-12-01,User A,Support,Triage,Large,Small,220,28.30,7.55,100,99,0
```

**Daily totals never approve a switch.** They show spend, and they can reject or block. Totals cannot show near copies, repeated questions, ungraded answers or the order in which candidates were tested. For an approval, add the [checks file](src/checks.md).

Checked counts are independent quality assessments of the candidate. Passed checks and serious mistakes (`critical`) are disjoint subsets of checked cases. Use zeroes when quality is unknown. The workspace decides for each person, so each person needs enough checks. With 70 checks for four people, nobody has enough. [First decision](start.html) and the gateway decide for the whole task. Reports group by employee, team, task and model pair, anchored to the latest date in the input. The period filter changes the spend that you see. The evidence always comes from all days. The importer accepts single-line fields, 1–80 character labels, up to 50,000 rows and 8 MiB.

The workspace warns when a provider stops one of your models or sends its requests to another one. The [list](src/retirements.js) covers OpenAI and Google. It is copied by hand from their pages, so check the linked page before you act on a date.

The estimated `candidate_usd` usually assumes equal token counts. When you add checks with at least 20 compared requests, the workspace replaces it with the measured cost, which includes longer answers and reasoning. A file from a comparison of several models has one more column, `compared`, with their number. A file from the judge can also have `version`, the version of the candidate that answered. Only the newest version counts.

Savings count only if the candidate costs less, also after its failed share is answered again by the current model, has no serious mistakes, at least 40 checks and evidence for a pass rate of 90% or higher. The evidence rule is a 95% confidence range that stays valid however often you look at the results. A workload is "below quality target" only when the whole range lies under the target. Otherwise it needs more samples. The [evaluation guide](evaluation/README.md) explains the rule. This is a screening rule. Biased or correlated samples can still mislead. Treat the estimate as potential savings on the recorded workload, before additional evaluation costs.
