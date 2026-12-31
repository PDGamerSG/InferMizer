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

- The workspace, the judge, the gateway and the replay count the candidates of one task by themselves. Candidates that come later need more, see below.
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
~~~

- **The correction holds.** With the split, no case is above 5%. The highest is a 3.8% chance of any wrong approval. Without it, eight candidates reach 25.3%.
- **Shared errors make it stricter than needed.** With strongly shared errors, eight candidates give 2.2%.
- **The price is missed switches.** With one good candidate among three, the rule finds it within 500 checks in 85.2% of runs instead of 92.0%. Among eight, 77.0% instead of 92.7%.

### Two gaps that the simulation found, and how they were closed

An earlier version of the rule had two gaps. Both are closed since 31 December 2026. The same program shows the rule before and after:

```sh
node evaluation/several.js --changes 31122026
node evaluation/several.js --changes 7
```

~~~text
Seed 31122026
Candidates added one after another, all just below 90%: any wrong approval
  before                                1 models   3.6%   2 models   5.0%   3 models   5.9%   8 models   9.0%
  now                                   1 models   3.6%   2 models   3.3%   3 models   4.2%   8 models   3.3%
A good model (95%) that comes first, second or third: found within 500 checks
  before                                no. 1  92.5%   no. 2  88.9%   no. 3  86.2%
  now                                   no. 1  92.5%   no. 2  73.7%   no. 3  60.7%
Copies of each question that pass or fail together, model just below 90%: wrong approval
  before                                1 times   3.6%   2 times  20.0%   5 times  53.1%   10 times  74.0%
  now                                   1 times   3.6%   2 times   3.3%   5 times   2.7%   10 times   1.7%
The same copies, good model (95%): found within 500 requests
  before                                1 times  92.5%   2 times  91.2%   5 times  91.8%   10 times  93.0%
  now                                   1 times  92.5%   2 times  65.9%   5 times  27.4%   10 times  13.1%
Copies that are only partly alike (half end like the first), model just below 90%: wrong approval
  before                                2 times  10.3%   5 times  20.8%   10 times  33.2%
  now                                   2 times   3.3%   5 times   2.7%   10 times   1.7%
One good model (95%) among eight, 4,000 calls: found, and any wrong approval
  all eight to the end                  others 90.0%  77.3%   wrong   2.7%   others 85.0%  77.3%   wrong   0.1%   others 75.0%  78.6%   wrong   0.0%
  hopeless ones dropped                 others 90.0%  78.7%   wrong   3.1%   others 85.0%  90.5%   wrong   0.1%   others 75.0% 100.0%   wrong   0.0%
~~~

The second seed gives the same picture: with eight candidates in a row 8.8% before and 3.7% now, and with every question twice 20.3% before and 3.7% now.

**Candidates added one after another.** The rule now treats the 5% as an amount to spend, an idea known as [alpha spending](https://pubmed.ncbi.nlm.nih.gov/7973215/). The candidates of the first day share the first part. Each later day gets a part of the rest: a half, a sixth, a twelfth and so on, which add up to one.

- The rest exists because the first comparison does not use the full 5%. The rule spreads its evidence over all pass rates, and the part below the target adds almost nothing when a model is approved. At a target of 90%, the first comparison therefore uses at most 4.36%. The proof is in the comment of `standing` in [engine.js](../src/engine.js). So nothing changes for a team that chooses its candidates before it starts.
- **Assumption:** the day on which a candidate is added does not depend on its own later answers. The bound holds for candidates that fail on the same questions.
- **Price:** a good model that comes second is found in 73.7% of runs instead of 88.9%, and one that comes third in 60.7% instead of 86.2%. At a target of 80%, almost nothing is left for later candidates.
- Evidence that replaces earlier evidence, instead of adding to it, counts as a later start as well.

**Near copies of a question.** Requests that differ only in numbers, spaces or capitals form a group, and each group counts once. The workspace and the judge use the average of its answers, and the gateway and this simulation the first one. A critical failure in a copy always counts. So does every copy in the check whether the candidate fails for one person.

- **Assumption:** the first request of each group passes or fails independently of other groups. Nothing is assumed about the copies.
- **Price:** if every question really comes twice, the same 500 requests hold only 250 units, and a good model is found in 65.9% of runs instead of 91.2%.
- For a task where the number is the point, such as converting amounts, `--count-copies` or `policy.copies: "each"` counts every request.
- Copies in other words are still not found. If half of them end like the first one, two copies of each question gave 10.3% wrong approvals before. So take requests at random from different people and days.

**Lost power.** With one good model among eight, the rule finds it in 77.3% of runs.

- **Kept:** the gateway stops copies for a candidate when its checks already prove that it misses the target, except for one in twenty. The same 4,000 calls then find the good model in 90.5% of runs if the others are at 85%, and in all runs if they are at 75%. If the others are just below 90%, it changes little. Wrong approvals do not rise beyond sampling error, because a stopped candidate can no longer be approved. The replay does not do this yet.
- **Not kept:** a test of each candidate against today's model, a choice of the best two after 80 questions, and evidence only from above the target. The programs for these three trials were not kept, so this page gives no numbers for them.

## Checking a judge as labels arrive

On 31 December 2026 we ran `node evaluation/labels.js`. Each setting has 1,000 runs with seed 11. One person labels independent answers in random order. We look at 30 labels and every five after that, up to the full batch. Each cell gives the share of runs approved at least once, **old / now**. Below the 90% goal, every approval is wrong.

“Right” is how often the candidate is right. “Bad passed” is the share of bad answers the judge accepts. Each column gives the batch size and the share of good answers the judge rejects. The last row counts any approval across five candidates tried on successive days.

| Right | Bad passed | 300, 0% | 1,000, 0% | 300, 5% | 1,000, 5% |
|---|---|---|---|---|---|
| 89.9% | 100.0% | 8.9% / 2.5% | 14.7% / 4.0% | 2.4% / 2.4% | 4.0% / 4.0% |
| 89.9% | 50.0% | 4.7% / 2.5% | 12.1% / 5.4% | 0.4% / 0.4% | 0.1% / 0.1% |
| 89.9% | 30.0% | 1.7% / 1.1% | 6.2% / 3.5% | 0.3% / 0.3% | 0.1% / 0.1% |
| 89.9% | 0.0% | 0.2% / 0.2% | 0.0% / 0.0% | 0.2% / 0.2% | 0.0% / 0.0% |
| 88.0% | 100.0% | 2.6% / 0.8% | 2.7% / 0.9% | 0.6% / 0.6% | 0.9% / 0.9% |
| 88.0% | 50.0% | 1.1% / 0.5% | 0.9% / 0.7% | 0.0% / 0.0% | 0.0% / 0.0% |
| 88.0% | 30.0% | 0.3% / 0.1% | 0.0% / 0.0% | 0.0% / 0.0% | 0.0% / 0.0% |
| 88.0% | 0.0% | 0.0% / 0.0% | 0.0% / 0.0% | 0.0% / 0.0% | 0.0% / 0.0% |
| 95.0% | 100.0% | 89.2% / 69.9% | 100.0% / 99.9% | 69.1% / 69.1% | 99.9% / 99.9% |
| 95.0% | 50.0% | 85.1% / 75.7% | 100.0% / 99.9% | 60.7% / 60.7% | 99.9% / 99.9% |
| 95.0% | 30.0% | 80.0% / 75.0% | 100.0% / 99.9% | 57.8% / 57.8% | 99.9% / 99.9% |
| 95.0% | 0.0% | 55.1% / 55.1% | 99.8% / 99.8% | 55.1% / 55.1% | 99.8% / 99.8% |
| 98.0% | 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| 98.0% | 50.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| 98.0% | 30.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| 98.0% | 0.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% | 100.0% / 100.0% |
| 89.9% each of five | 100.0% | 35.6% / 3.1% | 52.3% / 3.4% | 3.5% / 3.0% | 3.8% / 3.4% |

The old rule treated each look as the only one. Each group now allows for repeated looks and shares the risk across candidates. That costs more labels. With a judge that accepts everything, the first candidate needs 40 perfect labels to support 90%, up from 35.

One result reached 5.4%. We repeated that setting 20,000 times with seed 31122026. Wrong approvals fell from 9.605% to 4.33%. These simulations cannot prove a 5% limit. They do not cover a person picking easy answers or a judge that changes over time.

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

## What waiting costs

A strict rule misses or delays some good models. The workspace shows both sides for each workload:

- **Waiting:** what the current model cost more than the candidate would have, in the period on the page. This is a difference of costs. It is a missed saving only if the candidate is good enough, and the text says so.
- **Risk:** how many of 100 answers could be bad, as the range that the checks still allow, beside the limit. A model is approved only when the whole range lies under the limit.

They stay two facts. Nobody has measured what a bad answer costs a team, so the page does not add them up. It shows no countdown and no "approve anyway".

Showing savings beside quality is not new. [LLMShift](https://github.com/DeChuks-hub/llmshift) lists the pass rate, its 95% range and the monthly saving in one table. [LiteLLM Lens](https://docs.litellm.ai/docs/proxy/lens/model-optimizations) and [Datadog](https://www.datadoghq.com/blog/online-experiments-agent-observability/) also put both on one page. In the public pages that we read on 31 December 2026, we found no tool that shows, beside the decision on a model, what the current model already cost more while the team waited. That list is not complete: some product pages did not open.

Work on experiments often combines the two sides. [Datadog](https://docs.datadoghq.com/experiments/statistics/expected_regret_and_evsi/) compares the expected regret of a decision today with that after one more week. [VWO](https://help.wingify.com/hc/en-us/articles/59066062029977-How-Wingify-Calculates-a-Winning-Variation) decides when the potential loss is small enough. [Schultzberg and Frånberg](https://arxiv.org/abs/2608.12949) add a cost for each observation to the loss of a wrong decision. A combined value needs a price for a bad outcome, which a team rarely has for a model's answers.

## What the hold costs

A workload with enough evidence can still be put on hold because of its newest checks. The first rule for this (A) compared them with a *perfect* time before. Five failures in the newest group are then enough, whether it holds 50 checks or 100. Five in 100 are what a model with 95% right answers makes, so most holds are chance. An earlier note named 15% of looks. That is true only for 20 checks a day.

[hold.js](../evaluation/hold.js) compares ten rules on the same simulated checks. Every rule comes on top of the main rule: all checks together must support the goal of 90%.

| | The switch waits when |
|---|---|
| A | the newest 50 would be a fall after a perfect start (used until 31 December 2026) |
| B | the newest 50 fell against the checks before them, or are clearly under the goal |
| C1, C2 | the newest 50 or 200 are proven to be under the goal |
| C3 | the checks since any day are proven to be under the goal, with 5% shared among all days |
| D1, D2 | more of the newest 100 or 200 are bad than the goal allows |
| D3 | the same, for any group of newest days with at least 100 checks |
| D4 | D3, or a smaller newest group already proves a rate under the goal (in use) |

```sh
node evaluation/hold.js
```

~~~text
Steady model, 10 checks a day, 1,000 checks. Looks on hold, and runs with any hold
                                      92% looks         runs    95% looks         runs    98% looks         runs
A  old: against a perfect start           16.2%        16.0%         8.6%        90.7%         0.3%        14.7%
B  fall, or newest 50 under goal           1.2%         4.7%         0.9%        38.5%         0.1%         8.0%
C1 newest 50 under goal                    0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C2 newest 200 under goal                   0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C3 under goal since any day                0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
D1 newest 100 over the limit               2.9%         4.7%         0.8%        18.7%         0.0%         0.0%
D2 newest 200 over the limit               0.2%         1.0%         0.1%         1.2%         0.0%         0.0%
D3 any newest 100 or more over             4.4%         5.2%         1.2%        20.0%         0.0%         0.0%
D4 D3, or a small group proves it          4.4%         5.2%         1.2%        20.0%         0.0%         0.0%
none: only all checks together             0.0%         0.0%         0.0%         0.0%         0.0%         0.0%

Steady model, 20 checks a day, 1,000 checks. Looks on hold, and runs with any hold
                                      92% looks         runs    95% looks         runs    98% looks         runs
A  old: against a perfect start           27.5%        17.2%        15.1%        95.3%         0.7%        21.8%
B  fall, or newest 50 under goal           1.6%         3.7%         1.3%        32.2%         0.2%         9.3%
C1 newest 50 under goal                    0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C2 newest 200 under goal                   0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C3 under goal since any day                0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
D1 newest 100 over the limit               3.0%         3.8%         0.8%        15.3%         0.0%         0.0%
D2 newest 200 over the limit               0.3%         0.8%         0.0%         0.8%         0.0%         0.0%
D3 any newest 100 or more over             4.2%         4.3%         1.1%        16.2%         0.0%         0.0%
D4 D3, or a small group proves it          4.2%         4.3%         1.1%        16.2%         0.0%         0.0%
none: only all checks together             0.0%         0.0%         0.0%         0.0%         0.0%         0.0%

Steady model, 100 checks a day, 1,000 checks. Looks on hold, and runs with any hold
                                      92% looks         runs    95% looks         runs    98% looks         runs
A  old: against a perfect start           69.8%        18.0%        50.7%        98.2%         5.0%        38.2%
B  fall, or newest 50 under goal           1.6%         1.0%         2.0%        14.3%         0.9%         9.0%
C1 newest 50 under goal                    0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C2 newest 200 under goal                   0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
C3 under goal since any day                0.0%         0.0%         0.0%         0.0%         0.0%         0.0%
D1 newest 100 over the limit               2.2%         1.3%         0.9%         6.7%         0.0%         0.0%
D2 newest 200 over the limit               0.0%         0.0%         0.1%         0.7%         0.0%         0.0%
D3 any newest 100 or more over             2.2%         1.3%         1.0%         6.7%         0.0%         0.0%
D4 D3, or a small group proves it          2.2%         1.3%         1.0%         6.7%         0.0%         0.0%
none: only all checks together             0.0%         0.0%         0.0%         0.0%         0.0%         0.0%

Falls from 95%, 20 checks a day. Median checks until the switch waits, and share within 200
                                         to 88%       in 200       to 85%       in 200       to 70%       in 200
A  old: against a perfect start              40       100.0%           20       100.0%           20       100.0%
B  fall, or newest 50 under goal            100        72.9%           60        93.6%           40       100.0%
C1 newest 50 under goal                     240        43.2%          140        75.0%           60       100.0%
C2 newest 200 under goal                    240        43.2%          140        75.0%           60       100.0%
C3 under goal since any day                 240        43.2%          140        75.0%           60       100.0%
D1 newest 100 over the limit                 80        94.9%           60       100.0%           40       100.0%
D2 newest 200 over the limit                140        80.5%          100        98.9%           40       100.0%
D3 any newest 100 or more over               80        95.6%           60       100.0%           40       100.0%
D4 D3, or a small group proves it            80        95.6%           60       100.0%           40       100.0%
none: only all checks together              240        43.2%          140        75.0%           60       100.0%

Falls from 98%, 20 checks a day. Median checks until the switch waits, and share within 200
                                         to 88%       in 200       to 85%       in 200       to 70%       in 200
A  old: against a perfect start              40       100.0%           40       100.0%           20       100.0%
B  fall, or newest 50 under goal             60        77.0%           60        94.8%           20       100.0%
C1 newest 50 under goal                over 600         0.5%          400         5.7%           60        99.8%
C2 newest 200 under goal               over 600         0.7%          380        10.2%          120       100.0%
C3 under goal since any day            over 600         0.0%          400         3.2%           80        99.8%
D1 newest 100 over the limit                100        93.7%           80        99.8%           40       100.0%
D2 newest 200 over the limit                180        78.0%          140        98.3%           80       100.0%
D3 any newest 100 or more over              100        94.3%           80        99.8%           40       100.0%
D4 D3, or a small group proves it           100        94.3%           80        99.8%           40       100.0%
none: only all checks together         over 600         0.0%          400         2.7%          120        99.5%

Falls from 95%, 100 checks a day. Median checks until the switch waits, and share within 200
                                         to 88%       in 200       to 85%       in 200       to 70%       in 200
A  old: against a perfect start             100       100.0%          100       100.0%          100       100.0%
B  fall, or newest 50 under goal            200        63.9%          100        90.0%          100       100.0%
C1 newest 50 under goal                     300        40.4%          200        73.6%          100       100.0%
C2 newest 200 under goal                    300        40.4%          200        73.6%          100       100.0%
C3 under goal since any day                 300        40.4%          200        73.6%          100       100.0%
D1 newest 100 over the limit                100        89.3%          100        99.6%          100       100.0%
D2 newest 200 over the limit                200        78.5%          100        98.7%          100       100.0%
D3 any newest 100 or more over              100        89.3%          100        99.6%          100       100.0%
D4 D3, or a small group proves it           100        89.3%          100        99.6%          100       100.0%
none: only all checks together              300        40.4%          200        73.6%          100       100.0%

Falls from 98%, 100 checks a day. Median checks until the switch waits, and share within 200
                                         to 88%       in 200       to 85%       in 200       to 70%       in 200
A  old: against a perfect start             100       100.0%          100       100.0%          100       100.0%
B  fall, or newest 50 under goal            100        82.8%          100        96.8%          100       100.0%
C1 newest 50 under goal                over 600         0.2%          400         6.3%          100        99.8%
C2 newest 200 under goal               over 600         0.7%          400        10.2%          200       100.0%
C3 under goal since any day            over 600         0.0%          400         4.7%          100        99.8%
D1 newest 100 over the limit                100        88.3%          100        99.5%          100       100.0%
D2 newest 200 over the limit                200        77.3%          200        98.2%          100       100.0%
D3 any newest 100 or more over              100        88.3%          100        99.5%          100       100.0%
D4 D3, or a small group proves it           100        88.3%          100        99.5%          100       100.0%
none: only all checks together         over 600         0.0%          400         2.7%          200        99.5%

Falls from 95% to 90%, which still meets the goal, 20 checks a day
                                         median       in 200
A  old: against a perfect start              40        99.8%
B  fall, or newest 50 under goal            200        52.3%
C1 newest 50 under goal                     440        23.1%
C2 newest 200 under goal                    440        23.1%
C3 under goal since any day                 440        23.1%
D1 newest 100 over the limit                120        77.6%
D2 newest 200 over the limit                200        51.0%
D3 any newest 100 or more over              120        78.7%
D4 D3, or a small group proves it           120        78.7%
none: only all checks together              440        23.1%

The same after 3,000 checks at 95%, 20 checks a day, 1,200 checks watched
                                         to 88%       in 200       to 85%       in 200       to 70%       in 200
A  old: against a perfect start              40       100.0%           20       100.0%           20       100.0%
B  fall, or newest 50 under goal            160        59.0%           80        88.0%           40       100.0%
C1 newest 50 under goal               over 1200         0.5%    over 1200         2.5%           60        99.5%
C2 newest 200 under goal              over 1200         0.5%          720         7.5%          120       100.0%
C3 under goal since any day           over 1200         0.0%         1020         0.0%          100        99.5%
D1 newest 100 over the limit                 80        91.5%           60       100.0%           40       100.0%
D2 newest 200 over the limit                160        78.5%          120        97.0%           60       100.0%
D3 any newest 100 or more over               80        92.0%           60       100.0%           40       100.0%
D4 D3, or a small group proves it            80        92.0%           60       100.0%           40       100.0%
none: only all checks together        over 1200         0.0%    over 1200         0.0%          460         0.0%

A model at exactly 90%. Runs with a hold at any of all looks, 20 checks a day
                                   1,000 checks 5,000 checks
A  old: against a perfect start          100.0%       100.0%
B  fall, or newest 50 under goal          80.5%       100.0%
C1 newest 50 under goal                    0.3%         1.5%
C2 newest 200 under goal                   0.5%         1.0%
C3 under goal since any day                1.0%         0.0%
D1 newest 100 over the limit             100.0%       100.0%
D2 newest 200 over the limit              99.5%       100.0%
D3 any newest 100 or more over           100.0%       100.0%
D4 D3, or a small group proves it        100.0%       100.0%
none: only all checks together             0.0%         0.0%

Falls from 97% to 70% in the middle of a day. Median checks until the switch waits, order known or hidden in one total
                                      100 known   100 hidden    300 known   300 hidden
A  old: against a perfect start              20           50           20          150
B  fall, or newest 50 under goal             30           50           30          150
C1 newest 50 under goal                      50          150           50          150
C2 newest 200 under goal                    110          150          120          150
C3 under goal since any day                  80          150           90          150
D1 newest 100 over the limit                 30           50           30          150
D2 newest 200 over the limit                 60          150           60          150
D3 any newest 100 or more over               30           50           30          150
D4 D3, or a small group proves it            30           50           30          150
none: only all checks together              110          150          130          150

20,000 random histories. Holds of a model that is good enough in total, and how often worse evidence lifts one
                                          holds pass to failmore on a day one more day
A  old: against a perfect start            2484            0            4            2
B  fall, or newest 50 under goal            832           16           23            8
C1 newest 50 under goal                     279            0            0            0
C2 newest 200 under goal                    205            0            0            0
C3 under goal since any day                 295            0            0            2
D1 newest 100 over the limit                758            0            0            0
D2 newest 200 over the limit                569            0            0            0
D3 any newest 100 or more over              809            0            0            0
D4 D3, or a small group proves it           832            0            0            0
none: only all checks together                0            0            0            0
~~~

- **A** holds a steady 95% model in 9% to 51% of looks. It also breaks its own promise: an added failure can move the border of the newest group and lift a hold.
- **B** holds much less, but worse evidence lifts a hold more often than under A.
- **C** never held a steady model here. Its price is high. Proof takes many checks, so after 3,000 good checks a fall from 95% to 85% stays unnoticed for 720 checks or more. In many cases C is no faster than the main rule alone.
- **D4** adds a case that D3 missed: 30 of the 30 newest answers can fail while a good day before keeps the group of 100 inside the limit. It cost nothing in this simulation.
- **D3** is the best of the others. It holds a steady 95% model in about 1% of looks and notices a fall to 85% after a median of 60 to 100 checks. It can be said in one sentence: "12 of the newest 100 were bad, and your goal allows 10."
- **D1 is not enough.** One more failure can complete the newest 100 and push an older bad day out, which lifts the hold. The random search missed this, and a test now shows it. Under D3 a failure can only add to each group, so it can never lift a hold.
- Waiting is the safe side, so it needs no proof. That is why D can be quicker than C.
- A model exactly at the goal is held at some time under D. It is also rarely approved at all.
- **Hidden order:** a daily total cannot show a fall inside the day. With one total of 300 checks, every rule waits until the end of that day.

The product uses D4. [The guide of the workspace](../src/README.md#recent-failures) repeats the measurement with single check records in several files.

## Limits

- These rates describe the rule. They do not cover faults in the program around it. Reviews on 31 December 2026 found more than 100 faults in InferMizer, for example evidence of an older model that still counted.
- All candidates here cost less and have no critical failures. A real switch also needs cost, safety and capability checks. The dashboard still uses the absolute goal.
- The guarantee applies to one chosen workload and rule. Pick the margin, model pair and scoring method before testing. Trying many and keeping the first success changes the risk. Repeated or changing traffic can break the assumptions.
- These are comparisons of methods. They do not measure which methods other teams use. They do not measure actual savings, speed or any vendor.
- [Replay recorded questions](../evaluation/README.md#replay-recorded-questions) to study a particular file. Shuffling a finite file without replacement measures sensitivity to order. It cannot prove a guarantee for future traffic.

## How few checks can be enough

31 December 2026. `node evaluation/capped.js`, 4,000 runs for each line, a look after every check.

The rule in use has no end: a team can always add checks. A stronger table is possible if the team fixes the last check before it starts. Then nobody may go on after it. Both keep wrong approvals under 5%.

| A model that is right | Rule in use, 200 checks | Checks until a yes | Fixed end at 200 | Checks until a yes |
|---|---|---|---|---|
| 88% | 0.7% | 56 | 1.4% | 60 |
| 89.9% | 2.5% | 71 | 4.5% | 87 |
| 95% | 53.5% | 100 | 70.7% | 105 |
| 98% | 99.1% | 67 | 99.9% | 61 |
| 100% | 100% | 40 | 100% | 37 |

- With 0, 1, 2 or 3 bad answers, the rule in use needs 40, 64, 84 or 103 checks. The fixed end needs 37, 61, 80 or 97.
- **We keep the rule in use.** The table saves three to six checks, and a team that reaches the end without an answer would have to start again.
- **There is a floor.** A test that is wrong in at most 5% of cases needs at least ln(20) / ln(1 / 0.9), which is 29 checks, even if every answer is good. For a model that is right 95% of the time, the average cannot be below 179 for a test that approves in the end.
- Choosing which answers to check helps little here. The answers that a judge likes are the ones that can hide a mistake. See [Optimal labelling designs](https://arxiv.org/abs/2611.29416) for a case where it helps more: finding small changes between two versions.

**What a small team can do:** take the task with the most requests, let several people read, and start with a model that you expect to be very good. A lower goal needs far fewer checks: for "8 of 10 good" a fixed end at 40 allows a yes after 16 checks without a bad answer. That is another promise, and InferMizer does not use it by itself.

## How many answers to read after a switch

31 December 2026. `node evaluation/weekly.js`, 1,000 runs for each number.

A model with 100 good checks behind it takes over a task. Then somebody reads a few new answers each week, taken at random. The alarm is the [hold rule](#what-the-hold-costs) that the workspace already uses: the newest 100 answers or more hold more than 10% bad ones, or a smaller group proves a rate under the goal.

| Read each week | Falls from 95% to 85%, noticed in 4 weeks | Falls to 70%, noticed in 4 weeks | False alarm in half a year, model right 95% | The same, right 98% |
|---|---|---|---|---|
| 5 | 6% | 32% | 4% | 0% |
| 10 | 14% | 75% | 7% | 0% |
| 15 | 25% | 95% | 14% | 0% |
| 20 | 36% | 99% | 14% | 0% |
| **25** | **91%** | **100%** | **16%** | **0%** |
| 30 | 93% | 100% | 11% | 0% |
| 50 | 99% | 100% | 20% | 0% |

- **Read 25 a week.** The jump between 20 and 25 has a simple reason: four weeks then hold 100 new answers. With fewer, good answers from before the switch still count in the group and hide the fall.
- A large fall shows early even with ten a week.
- With this rule, a model that is right 95% of the time gives a false alarm in about one of six half years. Step 5 now uses a better rule, see [below](#what-the-page-says-after-a-yes).
- What the page says after a switch is in the next tables.
- A running sum (CUSUM) notices a fall with fewer answers: with 15 a week in 76% of runs, but it also needs one more number to set, and in one step its false alarms are not fewer. Together with more reading at the first doubt they are, so step 5 uses it.
- An outside guide gives a similar amount: [at least 100 fresh cases every two to four weeks](https://hamelhusain.substack.com/p/evals-faq) (July 2025).

**Not covered:** a slow fall over months, answers that are not taken at random, and a reader who gets used to bad answers. To compare, somebody must still ask the larger model the same 25 requests.

### Why the gateway goes back sooner than the page

If new checks are weaker but not bad, step 5 says that the approval still holds. The gateway ends the switch when it gets the same checks. We measured a softer rule: keep the share, pause the next step, and go back only on a proven fall. `node evaluation/weaker.js`, 3,000 runs for each line, 25 answers a week.

| Rate before and after | Back within 4 weeks, today | Median week, today | Back within 4 weeks, softer | Median week, softer |
|---|---|---|---|---|
| 95%, no change | 54% | 3 | 1% | |
| 97%, no change | 25% | | 0% | |
| 98%, no change | 14% | | 0% | |
| 95% to 88% | 99% | 1 | 67% | 4 |
| 95% to 85% | 100% | 1 | 91% | 4 |
| 95% to 70% | 100% | 1 | 100% | 2 |

**We kept today's rule for the gateway.** The softer one notices a real fall about three weeks later, and a gateway acts without a person looking. The price is high for a model that passes only just: at a steady 95%, about half of such switches go back within a month without a reason. Page and gateway therefore answer differently, and the page says so.

### What the page says after a yes

Step 5 works in two steps. **At a first doubt it asks for 25 more answers in the same week,** and again, up to 100. **It says "go back" only when the sum is clear.** `node evaluation/weekly.js`, 2,000 runs for each line. The simulated reader follows the page. The numbers are the shares of runs that saw the message at least once.

| Rate before and after | A doubt in 4 weeks | Go back in 4 weeks | A doubt in 26 weeks | Go back in 26 weeks | Median week of "go back" | Extra answers a week |
|---|---|---|---|---|---|---|
| 99%, no change | 0% | 0% | 0% | 0% | | 0.0 |
| 98%, no change | 1% | 0% | 4% | 0% | | 0.0 |
| 97%, no change | 3% | 0% | 19% | 0% | | 0.2 |
| 95%, no change | 16% | 1% | 69% | 3% | | 1.9 |
| 95% to 88% | 90% | 77% | 100% | 100% | 3 | 22.8 |
| 95% to 85% | 98% | 97% | 100% | 100% | 2 | 24.0 |
| 95% to 70% | 100% | 100% | 100% | 100% | 1 | 7.5 |

**The rule.** A running sum over the tables since the switch. It compares a model that is right in 95 of 100 with one that is right in 85. A bad answer adds 1.10, a good one takes 0.11 away, and the sum never goes below zero. Above 1.1 there is a doubt, so one bad answer alone is none. From 5 on the page says "go back". This is a CUSUM chart, a known method for watching a share over time ([Reynolds and Stoumbos, 1999](https://www.tandfonline.com/doi/abs/10.1080/00224065.1999.11979900)). We chose 1.1, 5, 25 and 100 by looking at our own simulations and found no source for them. So we tested them on [cases they had not seen](#the-same-rule-on-cases-it-has-not-seen).

**Beside the rule before** (more than 10 bad among the newest 100). `node evaluation/monitor.js`, 26 weeks, 2,000 runs for each line:

| Case | Go back, two steps | Go back, before | Median week, two steps | Median week, before |
|---|---|---|---|---|
| Steady 95% | 3% | 18% | | |
| Steady 93% | 35% | 73% | | 16 |
| Steady 95%, mistakes in clusters | 35% | 47% | | |
| To 85% | 100% | 100% | 2 | 4 |
| To 88% | 100% | 100% | 3 | 4 |
| To 85% after 12 good weeks | 100% | 100% | 2 | 3 |
| One point down each week | 100% | 100% | 8 | 8 |
| To 85%, with 10 answers a week | 100% | 100% | 2 | 10 |

- **What it costs:** about two extra answers a week for a steady 95% model, and about 24 a week during a real fall.
- **Added after a review, and not part of the runs above:** a proven miss of the goal is always a "go back". A crossed line stays crossed, also if nobody looked at that moment. Copies of one question count once in the sum. A second sum with every copy raises a doubt at 5 and says "go back" at 15. After a way back, another yes needs its evidence from new questions in new tables alone, with half of the allowed chance of a wrong yes (47 good answers without a bad one, not 40).
- **What it does not solve:** mistakes that come in clusters still send a good model back in one of three half years. A model at 93% is above the goal and goes back in one of three as well. A slow fall is noticed as late as before.
- **It needs a person who reads on in the same week.** If nobody does, a doubt stays a doubt. After seven days without a new answer, the page says that nobody has read the answers it asked for, and advises to go back if nobody can read now. Unread answers in an open table also keep the week open.
- One more bad answer never gives a milder message. A simulation with 3,000 random sequences of tables checks this. Copies of a question do not count as good answers.
- **Costs too much:** the smaller model costs as much as today's model or more. The page then says to go back or to correct the costs.

### The same rule on cases it has not seen

31 December 2026. `node evaluation/watch-unseen.js`, 2,000 runs for each line. We chose the numbers of the rule by looking at the simulations above. So we wrote [new cases, seeds and expectations](watch-plan.md) first, and ran the program once after that. The plan explains the settings and the measures. The numbers of the rule did not change.

Each cell holds the result, with the expected range in brackets. A result outside its range is bold. “Back” means that the page said “go back”, within 4 or 26 weeks. Lines without a fall under the goal show false alarms. The mean week counts only the runs that went back, and it had no expectation.

| Line | Goal | Rate at the yes and after | Setting | Doubt | Back in 4 | Back in 26 | Median week | Mean week | Extra | As expected |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 90% | 95%, no change | as the page says | 67% (66–72%) | 0% (0–2%) | 2% (2–4%) |  | 12.0 | 1.8 (1.5–2.5) | yes |
| 2 | 90% | 96%, no change | as the page says | 42% (38–52%) | 0% (0–1%) | 1% (0–2%) |  | 9.6 | 0.8 (0.5–1.5) | yes |
| 3 | 90% | 93%, no change | as the page says | 96% (90–97%) | 6% (4–10%) | 36% (30–40%) |  | 12.7 | 6.9 (3.5–7) | yes |
| 4 | 90% | 92%, no change | as the page says | 100% (95–100%) | 15% (10–20%) | 69% (55–75%) | 17 (13–24) | 11.7 | 10.9 (6–11) | yes |
| 5 | 90% | 95% to 88% | as the page says | 100% (98–100%) | 77% (72–82%) | 100% (99–100%) | 3 (2–3) | 3.3 | 22.7 (19–26) | yes |
| 6 | 90% | 95% to 85% | as the page says | 100% (99–100%) | 95% (95–99%) | 100% (100%) | 2 (2) | 1.9 | 23.0 (20–28) | yes |
| 7 | 80% | 90%, no change | as the page says | 59% (55–75%) | 0% (0–2%) | 2% (1–5%) |  | 13.0 | 1.0 (0.8–2.2) | yes |
| 8 | 80% | 90% to 88%, still above the goal | as the page says | 85% (85–95%) | 2% (0–4%) | 11% (5–16%) |  | 13.6 | 2.4 (2–5) | yes |
| 9 | 80% | 90% to 85%, still above the goal | as the page says | 99% (97–100%) | 12% (7–20%) | 58% (40–70%) | 22 (13–26) | 11.8 | 6.7 (6–14) | yes |
| 10 | 80% | 90% to 70% | as the page says | 100% (100%) | 100% (98–100%) | 100% (100%) | 1 (1) | 1.3 | 16.4 (5–20) | yes |
| 11 | 95% | 97.5%, no change | as the page says | 64% (45–65%) | 0% (0–2%) | 3% (1–4%) |  | 13.3 | 2.3 (2–4) | yes |
| 12 | 95% | 96%, no change | as the page says | 96% (85–96%) | 8% (3–12%) | **50%** (25–45%) |  | 12.8 | 11.0 (6–13) | **no** |
| 13 | 95% | 97.5% to 92.5% | as the page says | 100% (98–100%) | **78%** (55–75%) | 100% (98–100%) | 3 (2–4) | 3.3 | 24.7 (20–32) | **no** |
| 14 | 95% | 97.5% to 88% | as the page says | 100% (100%) | 99% (94–100%) | 100% (100%) | 1 (1–2) | 1.6 | 22.4 (20–35) | yes |
| 15 | 95% | 97.5% to 85% | as the page says | 100% (100%) | 100% (99–100%) | 100% (100%) | 1 (1) | 1.3 | 19.8 (15–30) | yes |
| 16 | 90% | 95%, no change | 5 a week | 78% (65–82%) | 0% (0–2%) | 2% (1–5%) |  | 13.3 | 2.2 (2–4) | yes |
| 17 | 90% | 95% to 88% | 5 a week | 100% (98–100%) | 41% (32–52%) | 97% (96–100%) | 5 (4–7) | 6.9 | 13.4 (12–25) | yes |
| 18 | 90% | 95% to 85% | 5 a week | 100% (99–100%) | 66% (60–80%) | 100% (99–100%) | 3 (2–4) | 4.2 | **14.9** (18–32) | **no** |
| 19 | 90% | 95%, no change | 60 a week | 57% (55–75%) | 1% (0–2%) | 4% (2–7%) |  | 12.9 | 1.3 (1–2.5) | yes |
| 20 | 90% | 95% to 88% | 60 a week | 100% (100%) | 93% (88–98%) | 100% (100%) | 2 (1–2) | 2.2 | 20.9 (12–26) | yes |
| 21 | 90% | 95% to 85% | 60 a week | 100% (100%) | 100% (99–100%) | 100% (100%) | 1 (1) | 1.3 | 16.8 (8–22) | yes |
| 22 | 90% | 95%, no change | missed weeks | 54% (48–62%) | 0% (0–1%) | 2% (1–3%) |  | 14.0 | 1.3 (1–1.8) | yes |
| 23 | 90% | 95% to 88% | missed weeks | 100% (98–100%) | 57% (52–68%) | 100% (98–100%) | 4 (3–4) | 5.0 | 15.0 (12–19) | yes |
| 24 | 90% | 95% to 85% | missed weeks | 100% (99–100%) | 83% (80–92%) | 100% (100%) | 2 (2) | 2.9 | 16.0 (12–19) | yes |
| 25 | 90% | 95%, no change | nobody follows up | 67% (66–75%) | 0% (0–1%) | 3% (1–4%) |  | 14.1 | 0.0 (0) | yes |
| 26 | 90% | 95% to 88% | nobody follows up | 100% (98–100%) | 41% (27–45%) | 100% (98–100%) | 5 (4–7) | 6.1 | 0.0 (0) | yes |
| 27 | 90% | 95% to 85% | nobody follows up | 100% (99–100%) | 72% (62–80%) | 100% (100%) | 3 (3–4) | 3.7 | 0.0 (0) | yes |
| 28 | 90% | 95%, no change | stops at the first bad answer | 94% (85–97%) | 0% (0–2%) | 4% (2–9%) |  | 14.1 | 3.2 (2–5) | yes |
| 29 | 90% | 95% to 88% | stops at the first bad answer | 100% (98–100%) | **36%** (12–32%) | 100% (92–100%) | 6 (5–10) | 6.8 | 10.1 (8–18) | **no** |
| 30 | 90% | 95% to 85% | stops at the first bad answer | 100% (99–100%) | 62% (35–65%) | 100% (99–100%) | 4 (3–6) | 4.5 | 9.2 (8–18) | yes |
| 31 | 90% | 95%, no change | clusters of 0.2 | **86%** (68–82%) | 3% (1–4%) | 18% (9–22%) |  | 13.1 | 3.1 (2.5–4.5) | **no** |
| 32 | 90% | 95% to 88% | clusters of 0.2 | 100% (98–100%) | 75% (68–82%) | 100% (99–100%) | 3 (2–3) | 3.5 | 18.1 (17–25) | yes |
| 33 | 90% | 95% to 85% | clusters of 0.2 | 100% (99–100%) | 93% (91–98%) | 100% (100%) | 2 (2) | 2.1 | 19.1 (18–26) | yes |
| 34 | 90% | 95%, no change | clusters of 0.3 | **91%** (70–86%) | 6% (3–8%) | 34% (29–41%) |  | 12.5 | 3.6 (3–6) | **no** |
| 35 | 90% | 95% to 88% | clusters of 0.3 | 100% (98–100%) | 73% (66–80%) | 100% (99–100%) | 3 (2–3) | 3.6 | **16.0** (17–25) | **no** |
| 36 | 90% | 95% to 85% | clusters of 0.3 | 100% (99–100%) | 91% (88–97%) | 100% (100%) | 2 (1–2) | 2.3 | **17.5** (18–26) | **no** |
| 37 | 90% | 95%, no change | clusters of 0.5 | **97%** (80–95%) | 14% (10–22%) | 62% (62–85%) | 19 (9–20) | 11.5 | 4.0 (4–8) | **no** |
| 38 | 90% | 95% to 88% | clusters of 0.5 | 100% (97–100%) | 71% (62–78%) | 100% (98–100%) | 3 (2–3) | 3.8 | **11.2** (17–25) | **no** |
| 39 | 90% | 95% to 85% | clusters of 0.5 | 100% (98–100%) | 88% (80–94%) | 100% (99–100%) | 2 (1–2) | 2.5 | **12.8** (18–26) | **no** |

**Where the expectation was wrong.** 28 of 39 lines are as expected. Eleven are not:

- **Line 12, worse than expected.** With a goal of 95%, a model that is right in 96 of 100 is sent back in half of all half years. We expected at most 45%.
- **Lines 31, 34 and 37, worse than expected.** Mistakes in clusters raise a doubt more often than we thought: in 86%, 91% and 97% of half years. So they cost more reading. “Go back” itself is inside the range.
- **Lines 13 and 29, better than expected.** A fall from 97.5% to 92.5% at a goal of 95%, and a fall to 88% with a reader who stops early, show sooner than we thought.
- **Lines 18, 35, 36, 38 and 39, less extra reading than expected.** We set these ranges too high.

**What this shows**

- **The main lines hold with new seeds.** A steady 95% goes back in 2% of half years, and a fall to 85% shows in the second week.
- **A model just above its goal is often sent back.** At a goal of 90% that is 36% of half years for a steady 93% and 69% for a steady 92%. At a goal of 80% it is 58% for a steady 85%. The rule cannot tell such a model from a fall.
- **Clusters are the weakest place.** A steady 95% goes back in 18%, 34% and 62% of half years with clusters of 0.2, 0.3 and 0.5. The rule treats each answer as independent, and these are not.
- **A doubt that nobody follows up costs time.** A fall to 85% then shows in 4 weeks in 72% of runs instead of 95%, and a fall to 88% in 41% instead of 77%.
- **Few answers cost time too.** With 5 a week, a fall to 88% shows in 4 weeks in 41% of runs, although the reader follows each doubt.
- **A reader who stops at the first bad answer** finds a fall to 85% in week 4 instead of week 2.

**Beside an independent calculation.** Somebody else calculated a similar rule exactly, without a simulation. The sum is the bad answers minus 2.3 a week. At 2 somebody reads 50 more, and at 4 the alarm comes, but only after these 50. `exact` in the same program repeats the calculation. It gets 1.5% as well, and 2.55 weeks where the other calculation says 2.6.

| Rule | False alarm in 26 weeks, steady 95% | Mean week of “go back”, fall to 85% |
|---|---|---|
| Ours, simulated (lines 1 and 6) | 2% | 1.9 |
| The similar rule, exact | 1.5% | 2.6 |

Both are in the same range. Ours is faster and reads up to 100 more answers in a week instead of 50. This is no proof that our numbers are the best ones. Most of the sources behind the similar rule were read only as abstracts.

**Still not covered:** clusters that last for weeks, a rate that goes up and down, answers that are not taken at random, and a reader who makes mistakes.
