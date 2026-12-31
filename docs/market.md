# Where InferMizer can help teams choose a model

**Prioritize a defensible recommendation for one recurring task.** An employee might save money drafting release notes with a smaller model while still needing the current model for debugging. Show what passed, what failed, and how much switching just the eligible task could save. Keep the current model in place when evidence is incomplete.

## What InferMizer does today

| Capability | Implemented | Not implemented |
| --- | --- | --- |
| [Recommendations](../src/engine.js) | Groups evidence by employee, team, task and model pair. By default, requires a cheaper candidate, zero critical failures, at least 40 checks and evidence for a pass rate of 90% or more. | Capability checks and approved model lists. |
| [Dashboard](../src/app.js) | Opens a usage CSV in the browser, adds checked answers from a second file, explains each decision, tests other quality targets, warns when a vendor stops a model and exports decisions. | A check of the estimate against the vendor's invoice. |
| [Connectors](../connectors/README.md) | Fetch usage from Anthropic, OpenAI and LiteLLM. | A run with a real vendor account. |
| [Paired evaluator](../evaluation/README.md) | Scores structured answers from both models against an answer key, offline. Reports shared passes, gains, regressions, shared failures and critical misses. | Running models. |
| [Judge](../judge/README.md) | Grades written answers with another model in both orders, with a rubric for each task, and measures that judge against a person's labels. An unchecked judge cannot support a switch. | Labels from several people for one pair. |
| [Replay of logs](../replay/README.md) | Tests several models on requests from OpenAI, LiteLLM, Langfuse and OpenTelemetry logs, without a gateway in the request path. | A run with an export of a real customer. |
| [Comparison of rules](benchmark.md) | Calculates how often six approval rules let a bad model through, with one or several candidates. | Results on real models. [The plan](coderoute-plan.md) is fixed. |
| [Local models](../local/README.md) | Measure quality, speed, power and cost on this computer. | Computers other than a Mac laptop or an NVIDIA card without a stated power. |
| [Gateway](../gateway/README.md) | Compares models on copies of real requests, switches one task gradually and takes traffic back automatically. Raises alerts, and starts the evidence again when a provider changes a model. | Shared use by several computers. |
| [Team storage](../server/README.md) | Keeps usage, decisions, switches and savings in Postgres, with private links for members and three roles. | Sign-in through a company account. |
| [Usage proxy and cost converter](../proxy/README.md) | Optionally records token counts for one user's Responses API calls. Prices them with user-supplied rates, separating cached input. | Verified live Codex compatibility, multi-user attribution or billing reconciliation. |

The [savings planner](../src/planner.js) estimates evaluation overhead and fallback costs. The [rollout module](../src/rollout.js) gives advice on gradual switches. These are projections. Actual post-switch costs require separate measurements.

For example, 95 passes in 100 checks support a pass rate of at least 86.5%, so the engine withholds the recommendation. 99 of 100 clear the threshold at 93.3%.

**Main gap:** the evaluator counts regressions, but its CSV carries only candidate totals. The dashboard can therefore recommend a switch without showing what the candidate lost. The [answer log](../pairs.html) shows the lost cases, but on another page. No tool can tell whether the examples represent typical work. The [demo guide](demo.md) shows the current workflow.

## What other products already do

Read on the vendors' own pages on 31 December 2026. Most of these pages show no date. "Not mentioned" means that the linked pages say nothing about it. It does not prove that the product cannot do it. No product was tried.

| Product | Tests a cheaper model on | Judge checked by people | Rule for "good enough" | Goes back by itself |
| --- | --- | --- | --- | --- |
| [LiteLLM Lens](https://docs.litellm.ai/docs/proxy/lens/model-optimizations) (beta) | Live traffic, copies and saved datasets | Not mentioned | At least 30 scores, and a 95% bound from a normal approximation. Several candidates at once, no correction mentioned | Not mentioned |
| [Metergraph](https://www.metergraph.dev/docs/guides/langfuse-evals/) | Captured requests, outside the request path | A judge that does not repeat its own earlier scores **cannot pass a model**. A check by people is not mentioned | Your minimum quality and allowed loss. Too few cases stay open | Not mentioned |
| [Tokenwise](https://tokenwisehq.com/) | Replayed traffic, through a proxy | Not mentioned | Goes back if scores drop by more than 10% | **Yes** |
| [LLMShift](https://github.com/DeChuks-hub/llmshift) (open source) | Logs and background copies | Reports agreement with about 20 labels | A 95% pass rate by default, with 95% ranges | Not mentioned |
| [Datadog experiments](https://docs.datadoghq.com/experiments/statistics/analysis_methods/) | Live traffic and datasets | [Supported](https://docs.datadoghq.com/llm_observability/investigate/annotation_queues/), blocking is not mentioned | **Valid at every look** by default, with a [correction for several variants](https://docs.datadoghq.com/experiments/statistics/multiple_testing_correction/) | **Yes**, for [guardrail metrics](https://docs.datadoghq.com/feature_flags/use_cases/progressive_rollouts/) |
| [Microsoft Foundry](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/evaluate-model-router) | Datasets, against its own router | Advised | Your criteria. Its [toolkit](https://github.com/microsoft-foundry/Model-Router-Auto-Evaluation/blob/main/docs/methodology.md) gives 95% ranges | Not mentioned |
| [LangSmith](https://docs.langchain.com/langsmith/improve-judge-evaluator-feedback) and [Langfuse](https://langfuse.com/guides/llm-as-a-judge-calibration-skill) | Datasets and recorded runs | Both measure it. Blocking is not mentioned | Your own limits | Not mentioned |

### The closest work, one by one

Five sources come closest to the core of InferMizer. The announcements were read as a whole. Of the two papers, the summary and the sections on the method were read, not the proofs.

| Source | What it does better | What it does not mention, and InferMizer does |
| --- | --- | --- |
| [Datadog Online Experiments](https://www.datadoghq.com/blog/online-experiments-agent-observability/) (4 November 2026) | A random split of live users, with quality, cost, time and errors in one view, and the traces behind them. Its team reports its own switch: 44.3% lower cost, and more invalid tool calls that only the traces showed | A check of the judge that blocks a decision. Critical failures as a stop. Use without an account and on your own computer |
| [Bedrock prompt optimization and migration](https://aws.amazon.com/blogs/aws/amazon-bedrock-introduces-new-advanced-prompt-optimization-and-migration-tool/) (14 May 2026) | Rewrites the prompt for the new model and compares up to five models. Also reads images and PDF files | Uncertainty of the scores, a rule for approval, live traffic and a way back. It covers models on Bedrock |
| [LiteLLM Lens](https://docs.litellm.ai/docs/proxy/lens/model-optimizations) (beta) | Up to eight candidates on live, copied or saved requests, with whole agent runs | A correction for several candidates and for repeated looks, a check of the judge by people, a way back by itself |
| [SOLD](https://arxiv.org/abs/2611.29416) (version of 19 December 2026) | Needs fewer labels from people, because it chooses which answers to label and corrects the judge with them. Valid whenever labelling stops | It is a method, not a tool. It compares one update with one earlier model. Nothing on cost, several candidates or a switch |
| [BABR](https://arxiv.org/abs/2612.02027) (1 December 2026) | Decides for every single request, can ask a second model or a person, and proves limits for error and coverage | Needs trained models and three separate sets of data. Nothing on judges, repeated looks or changes after the start |

Two things to learn from them:

- **A chosen order of labels helps less here than we first thought.** SOLD needs fewer labels to find a small change between two versions. For the question "at least 9 of 10 good" the gain is small, because the answers that a judge likes are the ones that can hide a mistake. See [how few checks can be enough](benchmark.md#how-few-checks-can-be-enough).
- **Average quality can hide a new kind of error.** Datadog's judge saw almost no difference, while tool calls failed more often. InferMizer compares each tool call directly, but it does not count retries inside an agent's run.

### What this means for InferMizer

- **Not special any more:** copies of real traffic, a judge with a rubric, retirement dates, tests from logs, rollback, and running on your own computer. Several products have each of them.
- **Also not unique:** a rule that stays valid at every look, with a correction for several candidates. Datadog documents both for its experiments.
- **Not found elsewhere in this review:** a judge that must first agree with labels from people before its grades can support a switch, together with such a rule and an automatic way back, in one free tool on your own computer. That is a finding of a short review, not a proof.
- **Where others are ahead:** a choice of model for each single request, prompt changes for the new model, whole agent runs, images, fewer labels from people, pull requests, budgets for each team, and customers.

## What teams needed when they changed a model

From 21 public reports of September to December 2026: issues, pull requests, forum posts and one long team report. All 21 were opened at their source on 31 December 2026. Many are from single developers, so the counts show what is common in public reports and not in companies. The grouping is ours. No report describes an auditor.

| Need | Reports | InferMizer |
| --- | --- | --- |
| Show on own tasks that the new model is as good | 10 | Comparison on copies or logs, and the approval rule. For text only |
| Learn which requests the new model refuses or answers with nothing | 8, of which 6 name a refused setting | [Preflight](../replay/README.md#check-the-new-model-first) |
| Move before a model ends | 9 | Warnings in the workspace and the gateway |
| See the real cost after the change | 8 | Measured cost, with failed answers and thinking |
| Know which model answered each call | 5 | Partly. The gateway notices a new model behind a name. It keeps no list of calls |
| Test images and audio | 5 | Not possible. The replay skips such requests and says so |
| Catch empty and cut answers | 3 | They count as failures |

### Would InferMizer have helped?

Checked again on 31 December 2026, report by report, against what the code does now. This is our own judgment. None of these teams has used InferMizer.

| Answer | Reports | Why |
| --- | --- | --- |
| **Yes, mostly: 8** | A customer service team whose new model gave empty replies and called the wrong tool. AutoGPT, mem0, mundi.ai and Atomic Agent, whose new models refused a setting. Zoonk, which compared several candidates. ShopFlow, whose model had ended. An engineer who missed savings and did not know how to check | The preflight shows refused settings and empty answers before a switch. Retirement dates are shown. Several candidates can be compared under one rule. First decision answers the last case |
| **Partly: 5** | Cognition, which judged whole agent runs. masterytv, which had no real requests to test with. Learning Commons, which wanted to stop an automatic change by the vendor. A blogger whose prompts were too long for a local model. A user of a router that swapped models | Single answers and tool calls are compared, not whole runs. Requests are not invented for the user. The gateway notices another model behind a name, but only for calls that pass through it |
| **No: 8** | Four with images, speech or sound. Four users of a code editor, about hidden models, image descriptions and unexpected charges | InferMizer reads text only, and it cannot look inside another product |

The preflight, the replay and the gateway need a command line. A person without one can use First decision, which finds none of the refused settings.

Some of the reports: [AutoGPT](https://github.com/Significant-Gravitas/AutoGPT/pull/17581) (30 November), [mundi.ai](https://github.com/BuntingLabs/mundi.ai/issues/31) (3 October), [mem0](https://github.com/mem0ai/mem0/issues/7417) (23 September), [Learning Commons](https://github.com/learning-commons-org/evaluators/pull/421) (3 November), [masterytv](https://github.com/masterytv/masterytv/pull/68) (21 December).

## Proposed future work

Each row lists only what remains to be built.

| Priority | Change | Acceptance check |
| --- | --- | --- |
| 1 | Carry the evaluator's four outcome counts into the dashboard. Link approved, de-identified cases to both model versions and a versioned rubric, and separate unresolved cases. | A candidate passes 99 of 100 checks but loses one critical case that the current model passed. The switch is already blocked. The dashboard must also show the regression and the failed case. |
| 2 | Record required capabilities and the approved model list for each task. Require an explicit match before considering the cost. | A candidate without tool calling earns no projected savings for a tool-dependent workflow, even at 100% observed quality. |
| 3 | Restrict individual detail in the team storage to the employee, and show everybody else totals by team. Roles and pseudonyms exist. | Changing a submitted team label cannot move spend across teams or expose another person's task history. |
| 4 | Reconcile the savings that the gateway measures with the vendor's invoice. Version the price sheet. | Reconcile a fixed workload against an actual bill. Trace each estimate to its price version. If prices are missing, label the estimate unavailable instead of rejecting the whole batch. |

## Scope and limits

Reviewed public vendor documentation on 31 December 2026. The comparison covers routing, cost attribution and evaluation. It does not establish vendor performance, feature exclusivity or achievable savings. The implementation status comes from this repository's code and documentation on the same date. The priorities are design proposals. Before automating any switch, compare the recommendation against independent human review on representative, consented examples.
