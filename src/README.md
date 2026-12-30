# Checking answers in the workspace

## One decision

`decide` in [engine.js](engine.js) makes every decision: status, reason and the savings that count now. The page, the chart, the downloaded list, the report, the judge and the replay only show its answer. If you add a place that shows a result, call `decide` there. Do not compare a rate or a cost with a limit anywhere else.

A workload is on hold, with no savings, when recent answers got worse. It is also on hold when the newest checks have so many failures that they would show a drop after a perfect start ("Review recent failures"). Otherwise a worse start could lift the hold. This costs time. In a simulation with 20 checks a day and 600 checks, a model that is right 95% of the time was on hold for this reason in 15% of looks, one at 97% in 4% and one at 99% in none of 1,500. More good answers end it.

## Versions

Only the newest version of a candidate counts. The newest is the version with the latest check date. If two versions have checks on that date, the first name in the alphabet counts. Checks without a version count as failed once any version is known. A critical failure counts whatever its version. The usage file can carry a `version` column after `compared`.

## Near copies

Requests that differ only in numbers, spaces or capitals form a group. One request of the group counts: the first by date and ID, whatever its result. Two things always count: a critical failure, and every answer in the check whether the candidate fails for one person.

## Rules that must hold

[evidence-rules.test.js](../test/evidence-rules.test.js) and [gateway-rules.test.js](../test/gateway-rules.test.js) test random evidence and events. More failures never help. Splitting, reordering or repeating files never makes a decision easier. Nothing removes a critical failure except a person who read that answer or a stated reason. To search further, run `RUNS=100 node --test test/evidence-rules.test.js`.

## Answers

A pair with no text and no tool calls on either side gives no evidence of a pass. A critical mark still counts. The judge skips these empty pairs.

The comparison reads long JSON numbers from the original text. This also works for tool arguments stored as JSON text. Ordinary numbers such as 1 and 1.0 match. A number rounded before it reached the file cannot be recovered.

## Add checks

Checks keep their own dates. They do not move the spending period. The first check sets the order in which candidates were tested. The chart of changes in quality also uses the check dates.

Use daily totals for each person, team, task and model pair. Different days add up. A repeated day counts once. If two totals disagree, the workspace keeps the smaller pass count, the larger failure and critical counts, and the larger number of candidates. It cannot tell which answers overlap. Send distinct checks from the same day in one file. Do not send running totals as new days.

The workspace uses the costs of the compared requests once it has at least 20. It reports critical failures without matching usage separately. They cannot be assigned to a workload until you open matching usage.
