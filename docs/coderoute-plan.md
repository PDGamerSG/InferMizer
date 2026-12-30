# Test on real models: the plan

This plan was written on 31 December 2026, before anybody on this project opened the data. The code in [coderoute.js](../evaluation/coderoute.js) was finished at the same time. The result will be published here, also if it is bad for InferMizer.

**What was known before:** the paper and the data set's description. The paper says that the cheapest model is acceptable for about two thirds of the requests, and that the reference is needed for 11%. So a target of 90% will probably reject most switches.

## Data

[CodeRouteBench](https://huggingface.co/datasets/SangforAI/CodeRouteBench) (CC BY 4.0, [paper](https://arxiv.org/abs/2612.10245)) holds 2,000 coding requests of one company in 14 categories. Each has answers from a strong reference model and five cheaper models, with token counts, the cost at frozen prices and a judgment: is this answer as acceptable as the reference's?

These are answers of real models. The judgments come from a judge model. The authors report 91.7% agreement with people on 1,494 comparisons, with 6.6% false rejections and 1.7% false acceptances.

## Method

1. A category stands for a task. The reference stands for the model in use today. "Acceptable" counts as passed.
2. 200 random splits with the fixed seed 20261231. 70% of the requests decide, and the other 30% measure.
3. Five ways to choose a model for each category, from the first part only:
   - **Keep the reference**
   - **Always cheapest:** the candidate with the lowest mean cost
   - **Best single model:** the cheapest candidate whose measured rate over all requests reaches the target
   - **Raw rate per task:** for each category, the cheapest candidate whose measured rate reaches the target, from 40 requests
   - **InferMizer:** the rule in [engine.js](../src/engine.js), with its correction for five candidates. The cheapest approved candidate wins. Without an approval, the reference stays.
4. Targets: 90% is the main result. 85%, 80% and 70% show what a team gets that accepts more.

## What is reported

- **Saving** against the reference on the held-out requests, with the range of the middle 90% of splits. The splits overlap, so this range is not a confidence interval.
- **Saving after redo:** every answer that was not acceptable is paid again on the reference.
- **Not accepted:** share of all held-out requests whose answer was not acceptable.
- **Moved:** share of requests that left the reference.
- **Bad switches:** categories that moved to a model whose rate over all requests of the category is below the target.

## Limits

- One company, one kind of work, one set of models and one price list.
- The judge is not perfect. Its false acceptances make a candidate look better than it is.
- The data has no marks for critical failures, so that part of the rule is not tested.
- Categories are broader than the recurring tasks that InferMizer is made for. Requests inside a category differ more.
- The bad switches are measured with all requests of a category, which include the ones that decided.

## Changes to the plan

- **31 December 2026, before the data was opened:** a category without any request in the deciding part moved to the first model by mistake. It now keeps the reference, as rule 3 says. A reviewer found it in the code. A test covers it.

## Run it

Download the data set to a folder, then:

```sh
node evaluation/coderoute.js FOLDER
```

The program keeps only categories, judgments and costs in memory. It never prints a request or an answer.

## Result

Not run yet.
