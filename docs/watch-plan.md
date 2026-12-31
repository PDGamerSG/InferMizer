# Plan: test the check after a switch on cases it has not seen

Written on 31 December 2026, before the first run. The results come later, in [benchmark.md](benchmark.md), beside these expectations.

After a switch a person reads 25 answers a week. A running sum gives a doubt from 1.1 on. The page then asks for 25 more answers at once, up to 100 more in one week. From 5 on it says “go back”. We chose these four numbers by looking at simulations. So those simulations cannot show that the numbers are good. This plan fixes new cases, seeds and measures first, and says what we expect.

## Rules for this test

- The program is `evaluation/watch-unseen.js`. It uses the real functions of the page: `stands` from `src/watch.js` and `decide` from `src/engine.js`.
- 2,000 runs a line. Each line has its own seed, 4000 plus its number. No study in this repository used these seeds before.
- The full program runs once. If a fault in the program makes a second run necessary, the document says so and shows what changed. A short try with few runs and another seed may check that the program works.
- Every line is published, also the bad ones. A line is as expected only if each of its numbers is inside its range. Shares are rounded to full percent first.
- The numbers of the rule stay as they are, whatever comes out.

With 2,000 runs, chance alone moves a share of 3% by about 1 point and a share of 50% by about 2 points.

## Which two models the sum compares

The comparison follows from the goal alone, as in `fallSum`. The first model is halfway between the goal and perfect. The second is as far below the goal as the first is above it. For a goal of 90% these are 95% and 85%. For 80% they are 90% and 70%, and for 95% they are 97.5% and 92.5%. A bad answer adds 1.10 for every goal, because the second model always makes three times as many mistakes as the first. A good answer takes away 0.25 at a goal of 80%, 0.11 at 90% and 0.05 at 95%. The rate that the model had at the yes is not used. A model that was right in 99 of 100 and is now right in 95 of 100 has become worse, but the sum does not look for that. It asks only if the answers since the switch look more like the second model than the first.

## How a run works

1. Good and bad answers come at random at the first rate until the page would say yes, with 1,000 answers at most. Runs without a yes are drawn again. So a line “steady 92%” is about a model that got its yes by luck.
2. From the switch on, the answers have the second rate, for 26 weeks or until the page says “go back”.
3. The reader follows the page. At a doubt somebody reads 25 more in the same week, and again, until the page says that it is enough for this week. That is at 125 answers in the week.

The special settings change one thing each:

- **5 or 60 answers a week:** the first table of each week has this size. More reading at a doubt stays 25 at a time.
- **Missed weeks:** each week, nobody reads with a chance of one in three. The weeks still count.
- **Nobody follows up:** 25 answers a week and never more, also at a doubt.
- **Stops at the first bad answer:** the reader ends each table right after its first bad answer. At a doubt this person opens up to four more tables in the week and does the same in each.
- **Clusters:** after the switch, an answer repeats the fate of the one before with a chance of 0.2, 0.3 or 0.5. The share of bad answers stays the same.

## Measures

- **Doubt:** share of runs with at least one doubt or “go back” in 26 weeks.
- **Back in 4** and **back in 26:** share of runs with “go back” in the first 4 and in 26 weeks. For a model above the goal this is a false alarm.
- **Median week** of “go back” over all runs. It is empty if fewer than half of the runs get there. We also print the mean week of the runs that went back. There is no expectation for it.
- **Extra:** answers a week beyond the first table, until the end of the run.

## What we expect

The ranges come from the tables that are already published, and from chances for a single week worked out by hand. For example, a doubt after one table of 25 needs 4 bad answers at a goal of 90%, 6 at 80% and 3 at 95%. Lines 1, 5, 6 and 34 were seen before with other seeds. Line 3 was seen in a simpler program. All other lines are new.

| Line | Goal | Rate at the yes and after | Setting | Doubt | Back in 4 | Back in 26 | Median week | Extra |
|---|---|---|---|---|---|---|---|---|
| 1 | 90% | 95%, no change | as the page says | 66–72% | 0–2% | 2–4% | | 1.5–2.5 |
| 2 | 90% | 96%, no change | as the page says | 38–52% | 0–1% | 0–2% | | 0.5–1.5 |
| 3 | 90% | 93%, no change | as the page says | 90–97% | 4–10% | 30–40% | | 3.5–7 |
| 4 | 90% | 92%, no change | as the page says | 95–100% | 10–20% | 55–75% | 13–24 | 6–11 |
| 5 | 90% | 95% to 88% | as the page says | 98–100% | 72–82% | 99–100% | 2–3 | 19–26 |
| 6 | 90% | 95% to 85% | as the page says | 99–100% | 95–99% | 100% | 2 | 20–28 |
| 7 | 80% | 90%, no change | as the page says | 55–75% | 0–2% | 1–5% | | 0.8–2.2 |
| 8 | 80% | 90% to 88%, still above the goal | as the page says | 85–95% | 0–4% | 5–16% | | 2–5 |
| 9 | 80% | 90% to 85%, still above the goal | as the page says | 97–100% | 7–20% | 40–70% | 13–26 | 6–14 |
| 10 | 80% | 90% to 70% | as the page says | 100% | 98–100% | 100% | 1 | 5–20 |
| 11 | 95% | 97.5%, no change | as the page says | 45–65% | 0–2% | 1–4% | | 2–4 |
| 12 | 95% | 96%, no change | as the page says | 85–96% | 3–12% | 25–45% | | 6–13 |
| 13 | 95% | 97.5% to 92.5% | as the page says | 98–100% | 55–75% | 98–100% | 2–4 | 20–32 |
| 14 | 95% | 97.5% to 88% | as the page says | 100% | 94–100% | 100% | 1–2 | 20–35 |
| 15 | 95% | 97.5% to 85% | as the page says | 100% | 99–100% | 100% | 1 | 15–30 |
| 16 | 90% | 95%, no change | 5 a week | 65–82% | 0–2% | 1–5% | | 2–4 |
| 17 | 90% | 95% to 88% | 5 a week | 98–100% | 32–52% | 96–100% | 4–7 | 12–25 |
| 18 | 90% | 95% to 85% | 5 a week | 99–100% | 60–80% | 99–100% | 2–4 | 18–32 |
| 19 | 90% | 95%, no change | 60 a week | 55–75% | 0–2% | 2–7% | | 1–2.5 |
| 20 | 90% | 95% to 88% | 60 a week | 100% | 88–98% | 100% | 1–2 | 12–26 |
| 21 | 90% | 95% to 85% | 60 a week | 100% | 99–100% | 100% | 1 | 8–22 |
| 22 | 90% | 95%, no change | missed weeks | 48–62% | 0–1% | 1–3% | | 1–1.8 |
| 23 | 90% | 95% to 88% | missed weeks | 98–100% | 52–68% | 98–100% | 3–4 | 12–19 |
| 24 | 90% | 95% to 85% | missed weeks | 99–100% | 80–92% | 100% | 2 | 12–19 |
| 25 | 90% | 95%, no change | nobody follows up | 66–75% | 0–1% | 1–4% | | 0 |
| 26 | 90% | 95% to 88% | nobody follows up | 98–100% | 27–45% | 98–100% | 4–7 | 0 |
| 27 | 90% | 95% to 85% | nobody follows up | 99–100% | 62–80% | 100% | 3–4 | 0 |
| 28 | 90% | 95%, no change | stops at the first bad answer | 85–97% | 0–2% | 2–9% | | 2–5 |
| 29 | 90% | 95% to 88% | stops at the first bad answer | 98–100% | 12–32% | 92–100% | 5–10 | 8–18 |
| 30 | 90% | 95% to 85% | stops at the first bad answer | 99–100% | 35–65% | 99–100% | 3–6 | 8–18 |
| 31 | 90% | 95%, no change | clusters of 0.2 | 68–82% | 1–4% | 9–22% | | 2.5–4.5 |
| 32 | 90% | 95% to 88% | clusters of 0.2 | 98–100% | 68–82% | 99–100% | 2–3 | 17–25 |
| 33 | 90% | 95% to 85% | clusters of 0.2 | 99–100% | 91–98% | 100% | 2 | 18–26 |
| 34 | 90% | 95%, no change | clusters of 0.3 | 70–86% | 3–8% | 29–41% | | 3–6 |
| 35 | 90% | 95% to 88% | clusters of 0.3 | 98–100% | 66–80% | 99–100% | 2–3 | 17–25 |
| 36 | 90% | 95% to 85% | clusters of 0.3 | 99–100% | 88–97% | 100% | 1–2 | 18–26 |
| 37 | 90% | 95%, no change | clusters of 0.5 | 80–95% | 10–22% | 62–85% | 9–20 | 4–8 |
| 38 | 90% | 95% to 88% | clusters of 0.5 | 97–100% | 62–78% | 98–100% | 2–3 | 17–25 |
| 39 | 90% | 95% to 85% | clusters of 0.5 | 98–100% | 80–94% | 99–100% | 1–2 | 18–26 |

In short, we expect these weak places: a model just above its goal is often sent back (lines 4, 9 and 12), clusters make false alarms common (lines 34 and 37), and a real fall shows later when nobody follows up or the reader stops early (lines 26, 27, 29 and 30).
