# Demo: from paired answers to a switch decision

This walkthrough scores synthetic paired answers offline, then opens the result in the dashboard. It needs Node.js 22 or later and a browser. There is nothing to install, no server to start and no API key. All demo figures are invented and say nothing about real models.

## 1. Score the pairs

From the repository root:

```sh
node evaluation/score.js --demo --checks checks.jsonl > evaluation.csv
node evaluation/score.js --demo --report
```

The first command writes two files: daily totals for the spend, and one line per check for the decision. It overwrites any existing `evaluation.csv` in that folder. Git ignores both. The second prints the paired counts as JSON:

| Task | `passed` / `checked` | `regressions` | `gains` | `bothFail` | `critical` |
| --- | --- | --- | --- | --- | --- |
| Ticket routing | 99 / 100 | 1 | 1 | 0 | 0 |
| Invoice extraction | 90 / 100 | 9 | 0 | 1 | 0 |
| Account changes | 99 / 100 | 1 | 1 | 0 | 1 |

A regression is a case the current model got right and the candidate got wrong.

## 2. Open the result in the dashboard

Open [app.html](../app.html) directly in a browser. It starts with separate built-in sample data. Choose **Open usage CSV** and select `evaluation.csv`. Ticket routing says "Totals only", because daily totals never approve a switch. Then choose **Add checks** and select `checks.jsonl`. With the default policy (90% target, 40 checks), expect:

> **1 workload can move to a smaller model**
> Estimated saving before retries and checks is $2.00 of $7.50 on 1 Dec.

| Task | Stage shown | Decision in the export | Why |
| --- | --- | --- | --- |
| Ticket routing | Ready | Recommend | The evidence supports a pass rate of at least 93.3%. Saves $2.00. |
| Invoice extraction | Not ready | More samples needed | 90 of 100 passed. That supports only 78.7%, and more checks at this rate would never prove 90%. |
| Account changes | Not ready | Critical failure | One critical miss blocks the switch, despite 99 passes. |

Select a task name to see its explanation. **Download decisions** exports the decision column.

## 3. Test the policy

- Move **Quality target** to 95%. Ticket routing becomes Promising and no workload is ready.
- Move it to 80%. Invoice extraction becomes Promising, because more checks could now be enough. The field does not go lower. At 78%, the workload would be Ready and the saving $4.00, even though it has nine regressions. Agree on the target before looking at savings.
- Account changes stays blocked at every target.

Select **Use standard policy** to restore the defaults.

## Use your own results

Follow the [input format and labeling rules](../evaluation/README.md#use-local-paired-results), save the pairs as `local-data/pairs.jsonl`, then run:

```sh
node evaluation/score.js --report < local-data/pairs.jsonl
node evaluation/score.js --checks local-data/checks.jsonl < local-data/pairs.jsonl > local-data/evaluation.csv
```

The scorer compares structured answers with an answer key you supply. It does not call models or grade free-form writing.

## Privacy

- The scorer and dashboard process files locally and send no data.
- Scorer output omits answers, expected results and example IDs. The checks file holds hashes of them, and a short or guessable text can be guessed from its hash. It still includes employee, team and task labels, as do dashboard exports. Use pseudonyms and keep request text out of labels.
- `local-data/` is ignored by Git. It is not encrypted or access-controlled.
- The optional [usage proxy](../proxy/README.md) is different: it sends full requests to OpenAI. This demo does not use it.

## Before a real switch

- "Ready" means the evidence passed a screening rule. It does not show that the candidate matches the current model. The dashboard cannot display regressions, so read the paired report too.
- Headline savings cover the recorded workload. Expand the what-if planner to include retry costs and evaluation overhead.
- The dashboard does not route traffic. The optional [gateway](../gateway/README.md) can move a small share of requests and take it back. Without it, move a small share yourself. Keep the current model as the fallback and continue checking answers.
- Re-evaluate on representative examples after any change to the task, model version, prompt or tools.

## Automated checks

```sh
node --test evaluation/score.test.js
```

The [tests](../evaluation/score.test.js) cover the counts in step 1 and confirm that the default policy recommends only ticket routing, with $2.00 in savings. They do not exercise the browser interface.

## One story from the invoice to the way back

`node evaluation/story.js --out local-data/story` writes an invented invoice, 70 answers from before a switch, and four weeks of 25 answers after it. It also prints the day of the switch.

1. Open [First decision](../start.html). Type the numbers of the invoice: 1,400 requests, 84 and 7. The models are Large and Small.
2. Open `answers-before.csv`. The smaller model forgets the amount in one of 70 replies. Mark that one as worse. Stop: the answer is yes, in small steps.
3. Download the page to sign.
4. Enter the day of the switch, and start the weekly check.
5. Open `week-1.csv` to `week-4.csv` one after another and read them. After week three the page says that the switch may go on, with less certainty. In week four, 12 of the newest 100 answers are bad and the goal allows 10. The page says to go back, until you confirm it.

A test walks through the same story on every change: [story.test.js](../test/story.test.js).

With the gateway, the same story needs four commands: `evidence --checks`, the printed `promote`, `status`, and `rollback` if you want to go back by hand. [yes-to-switch.test.js](../test/yes-to-switch.test.js) walks through it with simulated models, up to the way back after failures.
