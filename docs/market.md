# Where InferMizer can help teams choose a model

**Prioritize a defensible recommendation for one recurring task.** An employee might save money drafting release notes with a smaller model while still needing the current model for debugging. Show what passed, what failed, and how much switching just the eligible task could save. Keep the current model in place when evidence is incomplete.

## What InferMizer does today

| Capability | Implemented | Not implemented |
| --- | --- | --- |
| [Recommendations](../src/engine.js) | Groups evidence by employee, team, task and model pair. By default, requires a cheaper candidate, zero critical failures, at least 40 checks and evidence for a pass rate of 90% or more. | Capability checks and approved model lists. |
| [Dashboard](../src/app.js) | Opens a usage CSV in the browser, adds checked answers from a second file, explains each decision, tests other quality targets and exports decisions. | A check of the estimate against the vendor's invoice. |
| [Connectors](../connectors/README.md) | Fetch usage from Anthropic, OpenAI and LiteLLM. | A run with a real vendor account. |
| [Paired evaluator](../evaluation/README.md) | Scores structured answers from both models against an answer key, offline. Reports shared passes, gains, regressions, shared failures and critical misses. | Running models. |
| [Judge](../judge/README.md) | Grades written answers with another model in both orders, and measures that judge against a person's labels. An unchecked judge cannot support a switch. | Labels from several people for one pair. |
| [Local models](../local/README.md) | Measure quality, speed, power and cost on this computer. | Computers other than a Mac laptop or an NVIDIA card without a stated power. |
| [Gateway](../gateway/README.md) | Compares models on copies of real requests, switches one task gradually and takes traffic back automatically. | Shared use by several computers. |
| [Team storage](../server/README.md) | Keeps usage, decisions, switches and savings in Postgres, with private links for members and three roles. | Sign-in through a company account. |
| [Usage proxy and cost converter](../proxy/README.md) | Optionally records token counts for one user's Responses API calls. Prices them with user-supplied rates, separating cached input. | Verified live Codex compatibility, multi-user attribution or billing reconciliation. |

The [savings planner](../src/planner.js) estimates evaluation overhead and fallback costs. The [rollout module](../src/rollout.js) gives advice on gradual switches. These are projections. Actual post-switch costs require separate measurements.

For example, 95 passes in 100 checks gives a lower bound of 88.8%, so the engine withholds the recommendation. A 99/100 result clears the threshold at 94.6%.

**Main gap:** the evaluator counts regressions, but its CSV carries only candidate totals. The dashboard can therefore recommend a switch without showing what the candidate lost. The [answer log](../pairs.html) shows the lost cases, but on another page. No tool can tell whether the examples represent typical work. The [demo guide](demo.md) shows the current workflow.

## What six products already offer

| Product and source | Documented behavior | Implication for InferMizer |
| --- | --- | --- |
| [LiteLLM spend tracking](https://docs.litellm.ai/docs/proxy/cost_tracking) and [tag controls](https://docs.litellm.ai/docs/proxy/reject_clientside_metadata_tags) | Tracks spend across keys, users and teams. Administrators can restrict attribution tags to key metadata. | Connect costs to verified team membership. An employee label alone cannot authorize a report. |
| [Microsoft Foundry model router](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-router-how-it-works#how-a-request-is-routed) | Filters candidates by availability and capabilities such as function calling and structured outputs. Routing modes then trade off quality and cost. | A cheaper model with a high pass rate may still lack a required feature. Check compatibility before ranking savings. |
| [Amazon Bedrock intelligent prompt routing](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-routing.html) | Uses a fallback model and predicted quality differences within a model family. AWS lists application-specific performance feedback as a limitation under “Considerations and limitations.” | Evaluate actual workload examples alongside both models. Keep the current model as the fallback. |
| [LiteLLM Lens model optimizations](https://docs.litellm.ai/docs/proxy/lens/model-optimizations) (beta) | Compares a current model with candidates on live traffic, on copies of the last model call, or on a saved dataset. Scores come from user feedback or a judge with a rubric. | Copying traffic and judging it is no longer special. The difference must be the judge that has to pass a check by people before it counts, and the rule that decides. |
| [LLMShift](https://github.com/DeChuks-hub/llmshift) (open source) | Finds models in code and warns about retirement dates, turns logs into tests, compares several cheaper models, and opens a pull request. | Teams want to start from logs that they already have, without a gateway in the request path. |
| [LangSmith evaluation types](https://docs.langchain.com/langsmith/evaluation-types) and [experiment comparisons](https://docs.langchain.com/langsmith/compare-experiment-results) | Supports reference checks, pairwise comparisons, and inspection of individual improvements and regressions against a baseline. | The offline report already counts gains, regressions and shared failures. Show them beside each recommendation and let reviewers inspect the cases. |

## Proposed future work

Each row lists only what remains to be built.

| Priority | Change | Acceptance check |
| --- | --- | --- |
| 1 | Carry the evaluator's four outcome counts into the dashboard. Link approved, de-identified cases to both model versions and a versioned rubric, and separate unresolved cases. | A candidate passes 99 of 100 checks but loses one critical case that the current model passed. The switch is already blocked. The dashboard must also show the regression and the failed case. |
| 2 | Record required capabilities and the approved model list for each task. Require an explicit match before considering the cost. | A candidate without tool calling earns no projected savings for a tool-dependent workflow, even at 100% observed quality. |
| 3 | Restrict individual detail in the team storage to the employee, and show everybody else totals by team. Roles and pseudonyms exist. | Changing a submitted team label cannot move spend across teams or expose another person's task history. |
| 4 | Reconcile the savings that the gateway measures with the vendor's invoice. Version the price sheet. | Reconcile a fixed workload against an actual bill. Trace each estimate to its price version. If prices are missing, label the estimate unavailable instead of rejecting the whole batch. |

## Scope and limits

Reviewed public vendor documentation on 27 and 31 December 2026. The comparison covers routing, cost attribution and evaluation. It does not establish vendor performance, feature exclusivity or achievable savings. The implementation status comes from this repository's code and documentation on the same date. The priorities are design proposals. Before automating any switch, compare the recommendation against independent human review on representative, consented examples.
