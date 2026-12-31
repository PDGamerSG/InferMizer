# A first case on the page First decision

31 December 2026. One task from the [local study](local-study.md), taken through [First decision](../start.html) as a new user would do it.

**The answer was no.** granite4:micro cannot take over the return requests. It was right in 105 of 150, and it made one serious mistake.

## What was used

- **Task:** a shop receives a message and applies five return rules in order. There are 150 invented messages.
- **Smaller model:** granite4:micro on one computer. Its answers come from the measured run of the study. Nothing was run again.
- **In place of today's model:** the known right answers. No large model answered these requests. A real one makes mistakes too, so this case is harder for the small model than a real switch.
- **Costs:** $0.52 for 1,000 requests is an estimate for a hosted model. $0.03 is the measured local cost.

## What happened

The page shows nothing about the result while somebody reads. The rows show what it says if the reader stops there.

| Step | On the page |
|---|---|
| Open the table | 105 answers were equal and needed no reading. 45 differed |
| Stop after 10 read | 26 of 36 good. "Too close or too few to be sure" |
| Stop after 14 read | 31 of 45 good. "Keep Known right answers." The model misses the goal of 9 in 10 |
| Stop after 22 read | A chair arrived cracked, and the model offered an exchange in place of the refund. This serious mistake blocks the switch |
| All 45 read | 105 of 150 good, one serious mistake. The answer stays no |

A reader could stop after 14 answers.

**Why it failed:** 31 of the 45 wrong answers accept a return after more than 30 days, which rule 2 refuses. A clearer instruction may help. The page counts that as a new try with a new name.

## The other two tasks

| Task | Right | To read | Answer of the page |
|---|---|---|---|
| Invoice amounts | 137 of 150 | 13 | Not yet. At best, 111 more good answers in a row |
| Meeting times | 143 of 150 | 7 | Not yet. At best, 21 more good answers in a row |

The meeting times showed a weak point of the page, which was then repaired. The first 55 answers in the reading order were all equal, so the rule alone said yes before anybody had read a line. Then the seven mistakes came. Now the page asks a person to read at least ten answers that differ, or all of them, before it says yes.

## Limits

- The messages are invented and short. The right answers follow from written rules, so reading them needs no judgment. Real replies are harder to compare.
- One reader applied the rules to the first 14 answers. A program applied the same rules to the other 31. No customer or shop took part.
- This is a no. It does not show that a yes of this page is right.

## Do it again

1. Open First decision. Type the task, "Known right answers", granite4:micro, 1000 requests, 0.5193 and 0.0272.
2. Open [first-decision-returns.csv](../local/results/first-decision-returns.csv) in step 3.
3. Read the message, apply its rules and choose.

`node local/table.js` writes such a table for each task and model of the study.
