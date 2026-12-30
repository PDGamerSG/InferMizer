# How often does a cheaper model pass?

At **88% accuracy**, InferMizer approves **0.93%** of candidates by check 500. Wilson approves **2.78%**. A raw 90% cutoff approves **46.69%** at check 40. Looking again after each new check raises that to **68.78%**.

At **95% accuracy**, InferMizer takes a median of **171 checks**, against **99** for Wilson. The slowest 10% take at least 454 and 242 checks respectively. InferMizer approves 93.03% by 500, against 99.55% for Wilson. At 92% accuracy, InferMizer misses more than four in five good switches. The single test at 200 makes fewer bad approvals at 88% but approves only 79.65% at 95%.

These are calculations for independent checks under a fixed model of errors. They measure the rules. They say nothing about how well any particular model works for a team.

## Reproduce the table

Run either command from the repository root with Node.js 22 or later. No packages, credentials or downloads are needed.

```sh
node evaluation/benchmark.js
node evaluation/benchmark.js --json
```

The [script](../evaluation/benchmark.js) uses seed **20261231**. For each candidate accuracy it tests five absolute rules. Their results do not depend on the current model. It also tests parity against two current models. Each check uses a fresh question. In the paired examples the models succeed independently on that question. For candidate rate p and current rate q, a gain has probability p(1 − q) and a loss has probability q(1 − p). Shared mistakes in real work can change these results.

| Rule | When it approves |
| --- | --- |
| Raw40 | At least 90% pass at check 40. One look. |
| Raw | At least 90% pass at any check from 40 through 500. |
| Wilson | The lower end of the two-sided 95% Wilson interval reaches 90%. Look at every check from 40 through 500. |
| InferMizer | The [engine’s 95% confidence sequence](../src/engine.js) reaches 90% at its lower end. Same looks. |
| Exact200 | At check 200 only, the one-sided binomial upper tail under 90% is at most 5%. |
| Parity | Evidence against a loss of five percentage points or more reaches 20. Look at every pair from 40 through 500. |

**Bad** gives the share approved when the candidate falls short. **Good** gives the share approved when it meets the goal. A dash means that column does not apply. For the first five rules, 90% or higher meets the product goal. At exactly 90%, the tests are still at their statistical null boundary. For parity the candidate must beat the current rate minus five points. A drop from 95% to 90% fails that goal.

**Median** and **P90** count checks across all runs. Stop at the first approval. Otherwise use the full budget of 40, 200 or 500. A value of 500 can mean the rule never approved. Each pair counts as one check.

The first four result columns use exact probability calculations up to rounding. Start with probability one at zero checks. After each check, split the remaining probability among the possible new counts. Remove and record paths as soon as they pass. Parity tracks both gains and losses. **Sim** checks the approval rate separately with 10,000 seeded runs per model pair. The five absolute rows use the runs with the 85% current model. Sampling error can move Sim by about one percentage point in either direction at 50% approval. Printed 0% and 100% can hide small probabilities.

~~~text
Seed 20261231   10000 simulated runs per pair
Candidate Current Rule           Bad    Good  Median  P90     Sim
80.00%    -       Raw40        7.59%       -     40   40   7.65%
80.00%    -       Raw          9.33%       -    500  500   9.34%
80.00%    -       Wilson       0.02%       -    500  500   0.04%
80.00%    -       InferMizer   0.01%       -    500  500   0.02%
80.00%    -       Exact200     0.00%       -    200  200   0.00%
80.00%    85.00%  Parity       2.09%       -    500  500   2.04%
80.00%    95.00%  Parity       0.01%       -    500  500   0.00%
85.00%    -       Raw40       26.33%       -     40   40  26.40%
85.00%    -       Raw         36.05%       -    500  500  35.83%
85.00%    -       Wilson       0.40%       -    500  500   0.48%
85.00%    -       InferMizer   0.18%       -    500  500   0.22%
85.00%    -       Exact200     0.01%       -    200  200   0.01%
85.00%    85.00%  Parity           -  36.53%    500  500  36.35%
85.00%    95.00%  Parity       0.10%       -    500  500   0.08%
88.00%    -       Raw40       46.69%       -     40   40  47.55%
88.00%    -       Raw         68.78%       -     50  500  69.34%
88.00%    -       Wilson       2.78%       -    500  500   2.86%
88.00%    -       InferMizer   0.93%       -    500  500   0.91%
88.00%    -       Exact200     0.35%       -    200  200   0.30%
88.00%    85.00%  Parity           -  84.64%    245  500  85.07%
88.00%    95.00%  Parity       0.59%       -    500  500   0.50%
90.00%    -       Raw40            -  62.90%     40   40  63.12%
90.00%    -       Raw              -  91.11%     40  400  91.83%
90.00%    -       Wilson           -  12.96%    500  500  12.47%
90.00%    -       InferMizer       -   3.45%    500  500   3.41%
90.00%    -       Exact200         -   3.20%    200  200   3.29%
90.00%    85.00%  Parity           -  98.05%    148  344  98.13%
90.00%    95.00%  Parity       2.46%       -    500  500   2.16%
92.00%    -       Raw40            -  78.68%     40   40  78.47%
92.00%    -       Raw              -  99.47%     40   80  99.49%
92.00%    -       Wilson           -  52.19%    468  500  52.18%
92.00%    -       InferMizer       -  18.51%    500  500  18.82%
92.00%    -       Exact200         -  18.21%    200  200  18.40%
92.00%    85.00%  Parity           -  99.94%     98  219  99.93%
92.00%    95.00%  Parity           -  13.62%    500  500  13.40%
95.00%    -       Raw40            -  95.20%     40   40  95.10%
95.00%    -       Raw              - 100.00%     40   40 100.00%
95.00%    -       Wilson           -  99.55%     99  242  99.61%
95.00%    -       InferMizer       -  93.03%    171  454  92.80%
95.00%    -       Exact200         -  79.65%    200  200  78.68%
95.00%    85.00%  Parity           - 100.00%     57  120 100.00%
95.00%    95.00%  Parity           -  81.46%    267  500  82.40%
98.00%    -       Raw40            -  99.88%     40   40  99.88%
98.00%    -       Raw              - 100.00%     40   40 100.00%
98.00%    -       Wilson           - 100.00%     53   84 100.00%
98.00%    -       InferMizer       - 100.00%     64  121 100.00%
98.00%    -       Exact200         -  99.98%    200  200  99.97%
98.00%    85.00%  Parity           - 100.00%     40   67 100.00%
98.00%    95.00%  Parity           - 100.00%     81  178 100.00%

Several candidates for one task
            Each 88% right    Each 89.99% right  Median checks at 95%
Candidates  Same 5%  Split    Same 5%  Split      Same 5%  Split
1             0.93%  0.93%      3.43%  3.43%        171    171
2             1.85%  0.77%      6.74%  3.42%        171    229
3             2.77%  0.63%      9.93%  3.29%        171    251
5             4.57%  0.55%     16.00%  3.25%        171    290
8             7.21%  0.47%     24.34%  3.24%        171    328
~~~

## Choosing among several candidates

A team that tests eight cheaper models has eight chances to approve a bad one. The last part of the output shows it. If each candidate gets the full 5%, eight candidates that are all right just under 90% of the time give a wrong approval in 24.34% of cases. InferMizer therefore gives each candidate an equal part of the 5% ("Split"), and the chance stays at 3.24%.

The price is more checks for a good model: at 95%, a median of 251 with three candidates, against 171 with one. So test two or three likely candidates and not every model on the list.

- The workspace, the judge, the gateway and the replay count the candidates of one task by themselves.
- A closed test can need fewer checks when several candidates are good. It is not built, because an equal split is easier to check by hand.
- The number of different **tasks** is not corrected. With 20 tasks, expect that a wrong approval happens somewhere more often than in one task. The gateway keeps checking after a switch for this reason.

This matches the warning in recent work on [choosing a model by its calibration result](https://arxiv.org/abs/2612.25933): a narrow lead on the calibration questions often does not hold.

### Checked by simulation

The numbers above are calculated for candidates that fail independently. Real candidates often fail on the same hard questions. A separate program, [several.js](../evaluation/several.js), simulates that. It has its own random generator and shares only the rule itself. "Shared errors" is the correlation of a hidden difficulty of each question. 0 is independent. "Wrong final choice" takes the cheapest approved candidate. All results are simulated, and each has a sampling error of up to about 0.7 percentage points.

~~~text
Seed 31122026, 4000 runs, a look after every check from 40 to 500
                                    Models  Shared  Any wrong approval  Wrong final choice  Good model found
                                            errors    Full 5%  Split 5%    Full 5%  Split 5%   Full 5%  Split 5%
All just below 90%                       1       0       3.0%      3.0%       3.0%      3.0%      0.0%      0.0%
All just below 90%                       3       0       9.8%      3.5%       9.8%      3.5%      0.0%      0.0%
All just below 90%                       3     0.5       9.3%      3.8%       9.3%      3.8%      0.0%      0.0%
All just below 90%                       3     0.9       8.6%      3.1%       8.6%      3.1%      0.0%      0.0%
All just below 90%                       8       0      25.3%      3.1%      25.3%      3.1%      0.0%      0.0%
All just below 90%                       8     0.5      20.4%      2.5%      20.4%      2.5%      0.0%      0.0%
All just below 90%                       8     0.9      12.9%      2.2%      12.9%      2.2%      0.0%      0.0%
All at 88%                               1       0       0.9%      0.9%       0.9%      0.9%      0.0%      0.0%
All at 88%                               3       0       2.8%      0.9%       2.8%      0.9%      0.0%      0.0%
All at 88%                               3     0.5       2.9%      0.8%       2.9%      0.8%      0.0%      0.0%
All at 88%                               3     0.9       2.5%      0.8%       2.5%      0.8%      0.0%      0.0%
All at 88%                               8       0       7.5%      0.4%       7.5%      0.4%      0.0%      0.0%
All at 88%                               8     0.5       6.1%      0.3%       6.1%      0.3%      0.0%      0.0%
All at 88%                               8     0.9       4.2%      0.3%       4.2%      0.3%      0.0%      0.0%
All at 85%                               1       0       0.2%      0.2%       0.2%      0.2%      0.0%      0.0%
All at 85%                               3       0       0.5%      0.1%       0.5%      0.1%      0.0%      0.0%
All at 85%                               3     0.5       0.6%      0.1%       0.6%      0.1%      0.0%      0.0%
All at 85%                               3     0.9       0.7%      0.1%       0.7%      0.1%      0.0%      0.0%
All at 85%                               8       0       1.6%      0.1%       1.6%      0.1%      0.0%      0.0%
All at 85%                               8     0.5       1.1%      0.0%       1.1%      0.0%      0.0%      0.0%
All at 85%                               8     0.9       1.1%      0.0%       1.1%      0.0%      0.0%      0.0%
One at 95%, others just below 90%        1       0       0.0%      0.0%       0.0%      0.0%     92.7%     92.7%
One at 95%, others just below 90%        3       0       6.5%      2.3%       6.5%      2.3%     92.0%     85.2%
One at 95%, others just below 90%        3     0.5       6.3%      2.6%       6.3%      2.6%     93.1%     86.5%
One at 95%, others just below 90%        3     0.9       6.6%      2.3%       6.6%      2.3%     92.4%     85.0%
One at 95%, others just below 90%        8       0      22.6%      2.8%      22.6%      2.8%     92.7%     77.0%
One at 95%, others just below 90%        8     0.5      18.3%      2.2%      18.3%      2.2%     92.7%     77.8%
One at 95%, others just below 90%        8     0.9      11.8%      2.0%      11.8%      2.0%     92.7%     77.8%
All at 95%                               1       0       0.0%      0.0%       0.0%      0.0%     92.7%     92.7%
All at 95%                               3       0       0.0%      0.0%       0.0%      0.0%    100.0%     99.7%
All at 95%                               3     0.5       0.0%      0.0%       0.0%      0.0%     99.9%     99.1%
All at 95%                               3     0.9       0.0%      0.0%       0.0%      0.0%     98.4%     95.7%
All at 95%                               8       0       0.0%      0.0%       0.0%      0.0%    100.0%    100.0%
All at 95%                               8     0.5       0.0%      0.0%       0.0%      0.0%    100.0%     99.9%
All at 95%                               8     0.9       0.0%      0.0%       0.0%      0.0%     99.6%     97.1%

What breaks the guarantee (wrong approvals just below 90%)
Candidates added one after another: 1 gives 3.3%, 2 gives 4.7%, 3 gives 5.8%, 5 gives 7.2%, 8 gives 8.9%
Near copies of each question: 1 gives 3.6%, 2 gives 20.1%, 5 gives 54.2%, 10 gives 73.6%
~~~

- **The correction holds.** With the split, no case is above 5%. The highest is a 3.8% chance of any wrong approval. Without it, eight candidates reach 25.3%.
- **Shared errors make it stricter than needed.** With strongly shared errors, eight candidates give 2.2%.
- **The price is missed switches.** With one good candidate among three, the rule finds it within 500 checks in 85.2% of runs instead of 92.0%. Among eight, 77.0% instead of 92.7%.

Two things break the guarantee, and the tools cannot fully prevent them:

- **Adding candidates one after another.** The first candidate was judged when nobody knew of the others. Three in a row give 5.8% and eight give 8.9%. Choose the candidates before you start.
- **Near copies of a question.** If every question comes twice in slightly different words and both pass or fail together, wrong approvals rise from 3.6% to 20.1%. Five copies give 54.2%. The tools remove requests that repeat word for word. The judge and the replay warn when a fifth or more of the requests are equal except for their numbers, but they cannot see copies in other words. Take requests at random from different people and days.

## What parity costs

When both models score 85%, parity approves 36.53% by 500 under independent errors. The fixed InferMizer goal approves 0.18%. When both score 95%, parity approves 81.46%. At either rate, if they pass and fail on **exactly the same questions**, evidence grows much faster.

| Maximum loss in percentage points | First approval with zero disagreements |
| --- | ---: |
| 2 | 224 pairs |
| 5 | 88 pairs |
| 10 | 43 pairs |

The [paired test](../src/parity.js) scores a gain as +1, a loss as −1 and either tie as 0. For each proposed mean difference m above −1, it averages six products of factors `1 + b (Y − m) / (1 + m)`. The fixed values of b are 0.05, 0.15, 0.30, 0.50, 0.75 and 0.95. With only ties, raise each tie factor to the number of pairs and average. The table gives the first count where that average reaches 20 at m equal to minus the margin.

If the conditional mean given past checks stays at or below m, all factors are nonnegative and their conditional means are at most one. The average starts at one. Ville’s inequality bounds the chance it ever reaches 20 by 5%. Each product decreases or stays flat as m rises. Inverting the test gives a 95% lower bound for the difference. The mixture is a design choice. It can have little power for small gains over the margin, especially with many disagreements.

This uses one direction of the [paired test in sections 2.2–2.4](https://arxiv.org/pdf/2611.29416#page=6) with direct labels and a fixed mixture. It skips the paper’s judge, adaptive sampling and three-way decision. Parity allows some loss. It does not establish identical accuracy or protect against a specific critical failure.

## Limits

- All candidates here cost less and have no critical failures. A real switch also needs cost, safety and capability checks. The dashboard still uses the absolute goal.
- The guarantee applies to one chosen workload and rule. Pick the margin, model pair and scoring method before testing. Trying many and keeping the first success changes the risk. Repeated or changing traffic can break the assumptions.
- These are comparisons of methods. They do not measure which methods other teams use. They do not measure actual savings, speed or any vendor.
- [Replay recorded questions](../evaluation/README.md#replay-recorded-questions) to study a particular file. Shuffling a finite file without replacement measures sensitivity to order. It cannot prove a guarantee for future traffic.
