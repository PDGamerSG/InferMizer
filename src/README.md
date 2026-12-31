# Checking answers in the workspace

## One decision

`decide` in [engine.js](engine.js) makes every decision: status, reason and the savings that count now. The page, the chart, the downloaded list, the report, the judge and the replay only show its answer. If you add a place that shows a result, call `decide` there. Do not compare a rate or a cost with a limit anywhere else.

[worth.js](worth.js) compares the price difference with the cost of extra bad answers at the measured rate and the highest rate the checks still allow. The estimate never changes a decision or the savings that count. The panel keeps the price per task in memory and includes it in the report only when entered.

## Recent failures

A switch waits if any group of newest whole days has too many failures: more than the goal
allows in a group of 100 or more answers, or so many in a smaller group that they prove a
rate under the goal, such as 12 of 30. Here every answer counts on its own day, repeats and
answers without a grade included. The page says how many good answers in a row would end the
wait. A fall against earlier answers is shown for information.

Run `node evaluation/hold.js --records`. Each study has 600 runs, 20 independent
checks a day and a 90% goal. The second measurement uses two checks files with
one extra near copy each day.

For steady models we looked each day up to 1,000 checks, with seed 31122026.
The first number is the share of looks on hold when the full history qualifies.
The second is the share of all runs with such a hold.

| Pass rate | Rule alone, looks / runs | Checks files looks / runs |
| --- | --- | --- |
| 92% | 4.18% / 4.33% | 4.12% / 4.33% |
| 95% | 1.08% / 16.17% | 1.06% / 16.17% |
| 98% | 0% / 0% | 0% / 0% |

For falls we started at 95% for 600 checks, with seed 7. Among runs that
qualified then, we measured the median number of new checks until this rule or
the overall rule stopped the switch, and the share stopped within 200 checks.

| Fall to | Rule alone, median / within 200 | Checks files median / within 200 |
| --- | --- | --- |
| 88% | 80 / 95.63% | 80 / 95.63% |
| 85% | 60 / 100% | 60 / 100% |
| 70% | 40 / 100% | 40 / 100% |

## Versions

Only the newest version of a candidate counts. The newest is the version with the latest check date. If two versions have checks on that date, each of them must qualify. A failed check of an old version can therefore not bring its old results back. Checks without a version count as failed once any version is known. A critical failure counts whatever its version. Each version counts as one more candidate, because every new start is another chance to be approved by luck. So a second version needs stronger evidence than the first.

## Which evidence can approve

Only single checks can approve a switch. [checks.md](checks.md) says what one check holds and which code may read it. Daily totals show spend, reject and block. Where they alone would pass, the status is "Totals only".

An unproven judge can stop an approval and never support one. All graded answers and the sure ones alone must both pass.

## Near copies and repeated questions

Requests that differ only in numbers, spaces or capitals are one question. The checks are read twice:

- **For support**, each question counts once, with the average of all its answers over all days and files. A failure always lowers it.
- **For danger**, every answer counts on its own day. A repeat can never hide a fall.

[repeats.js](../evaluation/repeats.js) compares four ways to count a repeated question. For a model that is right 89.9% of the time, with 60 questions asked again on 100 days, the newest answer approved it in 14.2% of runs, because a team can ask again until it passes. The first answer, the worst and the average gave 0.0%, 0.0% and 0.0%. The first answer hides a later fall. The worst makes a model that is right 95% of the time look like 77% when each question comes five times. The average shows 95%, so the average counts.

A critical failure always counts and blocks the task for everyone who uses the same two models. The check whether a candidate fails for one person sees every graded answer.

## Rules that must hold

[evidence-rules.test.js](../test/evidence-rules.test.js) and [gateway-rules.test.js](../test/gateway-rules.test.js) test random evidence and events. More failures never help. Splitting, reordering or repeating files never makes a decision easier. Nothing removes a critical failure except a person who read that answer or a stated reason. To search further, run `RUNS=100 node --test test/evidence-rules.test.js`.

## Answers

A pair with no text and no tool calls on either side gives no evidence of a pass. A critical mark still counts. The judge skips these empty pairs.

The comparison reads long JSON numbers from the original text. This also works for tool arguments stored as JSON text. Ordinary numbers such as 1 and 1.0 match. A number rounded before it reached the file cannot be recovered.

## Add checks

Checks keep their own dates. They do not move the spending period. The first check sets the order in which candidates were tested. The chart of changes in quality also uses the check dates.

Use daily totals for each person, team, task and model pair. Different days add up. A repeated day counts once. If two totals disagree, the workspace keeps the smaller pass count, the larger failure and critical counts, and the larger number of candidates. It cannot tell which answers overlap. Send distinct checks from the same day in one file. Do not send running totals as new days.

The workspace uses the costs of the compared requests once it has at least 20. It reports critical failures without matching usage separately. They cannot be assigned to a workload until you open matching usage.
