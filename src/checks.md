# The check record

An approval comes only from check records. One record is one answer of a candidate that somebody or something judged. A checks file has one JSON object per line.

## What one check holds

| Field | Content |
|---|---|
| `type`, `v` | `"check"`, `1` |
| `id` | 16 hex digits: hash of the pair's own ID, the request and both answers. The same check has the same ID in every file |
| `family` | 16 hex digits: hash of the request without numbers, spaces and capitals. With `--count-copies`, of the exact request. The same question has the same family on every day |
| `date` | Day of the check, UTC, YYYY-MM-DD |
| `employee`, `team`, `task` | Labels of 1 to 80 characters. `team` is for spend only and never separates evidence |
| `current`, `candidate` | Names of the two models |
| `version` | The candidate's version as the provider named it. Left out if unknown |
| `outcome` | `"pass"`, `"fail"` or `"ungraded"` |
| `basis` | Who decided: `"rule"`, `"person"` or `"judge"`. Left out if ungraded |
| `sure` | `true` if the check may support an approval: a person's label, a fixed rule within its share, or a proven judge |
| `critical` | `true` for a mistake that must block |
| `costMicros`, `candidateCostMicros` | USD micros for this request, or `null` if unknown |

A second kind of line keeps the order of candidates, also when the file holds only one of them:

| Field | Content |
|---|---|
| `type`, `v` | `"candidates"`, `1` |
| `task`, `current` | The place that the candidates compete for |
| `tested` | List of `{candidate, version, since}`: each candidate and version that was tested, with the day of its first check |

A third kind of line says what the writer decided about each candidate:

| Field | Content |
|---|---|
| `type`, `v` | `"decision"`, `1` |
| `task`, `current`, `candidate` | The place and the smaller model |
| `status` | The writer's decision, such as `Recommend` or `Totals disagree` |
| `reason` | Why, in one sentence. Left out for a yes |
| `veto` | `true` if the reason is something that the checks cannot show: a mistake that only the usage file has, totals that disagree, or one language that fails among several |

A decision can turn a yes into a no and never the other way. If joined files hold several decisions for one candidate, the strictest counts. Every reader applies a veto, also after files were joined. The other decisions are for the gateway command, which reads one file: it starts nothing without a line that says yes and checks that confirm it. A file from before this line approves nothing at the gateway.

End each file with a line like `{"type":"end","v":1,"checks":60,"candidates":1,"decisions":1}`.
Count each kind of line before merging duplicate IDs. When files
are joined, add their closing counts, wherever those lines appear. Refuse a
missing closing line or a mismatch. Export older checks again from the original
answers so that a partial file cannot pass for a complete one.

A record never holds text of a request, an answer or a reason. A hash of a short or guessable request can still be guessed. Keep the file as private as the usage file.

## Joining files

1. The order of files and lines never matters. The same file twice changes nothing.
2. Records with the same `id` are one check. `critical` stays if any of them has it. A person outranks a rule and a judge. If two records of the same rank disagree, the worse outcome counts: fail, then ungraded, then pass.
3. A record with an unknown `v` or `type`, a missing field or a wrong value stops the file. The message names the line and never repeats its content.

## Reading the checks

For support, each family counts once with its average over all days and files.
A pass is worth one and a failure or missing grade is worth zero. For the sure
checks, average only sure answers and skip families without one. For a fall
in quality, count every answer on its own date, including repeats and missing
grades. The check for one person still uses every graded answer.

## Who may write and read

- **Written by:** `judge.js` for graded pairs, and the programs that know the right answers (`evaluation/score.js`, `local/run.js`). Nothing else.
- **Read by:** `src/checks.js`, and nothing else. It turns records into the input of `decide` in `engine.js`. The judge, its page, the workspace and the replay all call this one function.
- **Decided by:** `decide`, and nothing else. No other file compares a rate, a bound or a cost with a limit. The gateway is the one exception. It counts its own copies and uses the same `sequence` and `verdict`. Studies of the rule, curves and the policy preview of the live demo may calculate, but they approve nothing.
- **Shown by** everything else. A page, a chart, a CSV or a report repeats the answer and adds nothing to it.
- **Daily totals** (the usage CSV, the team storage) are for spend. They can reject and block. They never approve.

If a change needs a second reader, change this page first and say why.

## Joining independently graded exports

A single `sure` flag cannot tell us whether a person agreed with the judge.
The judge needs 30 independent answers that you and the judge both accept.
Only these agreements increase the share of fixed-rule passes that may count.
Rejected answers cannot offset grading errors.
So the judge also writes `grade` (pass, fail or error before a label) and `grader`
(16 hex digits for the judge and rubric, or "self" for a judge of its own work).
These two fields travel together. Recompute the share and proof after joining,
within each task, current model, candidate and version. Use the check ID for the draw.
A file without these fields cannot gain judge proof from another file.
A candidates line can also carry `planned`, a lower bound on the number compared,
when the replay or an older file gives a count without all the names.

The engine keeps separate counts for answers the judge passed, answers it rejected
and answers checked by a rule. It weights each group by its share of the answers.
Within each group it uses a rate that allows for looking after every label.
A group without labels contributes no passes. A judge rejection cannot help prove the judge.
The engine uses the same allowance for each group as for the candidate.
It calculates the rate again when the goal or the list of candidates changes.

This needs more labels than before. If the judge accepts everything, 35 perfect
labels used to support 90%. The first candidate now needs 40. Later candidates
need more. Take labels at random within each group.

For equal IDs only a person has higher rank. Keep a critical warning even when
a later file has a label. Reject conflicting identities. Treat missing prices as
unknown. The offline scorer uses the independent example ID as the request key
when the input has no request. Invented samples follow the same format.

## Names

Task, model and person names count as the same if they differ only in capitals, spaces or full-width letters. The first spelling is kept. So a critical failure of `large` also blocks `Large`. The usage file, the checks file, the judge and the page First decision all use `names()` in `src/engine.js`.

A failed call without a version counts as a try of its own if other answers of that model have a version. A timeout a day earlier can so make a yes need more checks. When the judge continues an output file from before versions were kept, the old tries without a version count as extra tries too. Both err on the safe side.
