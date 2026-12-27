# Where InferMizer can help teams choose a model

**Prioritize a defensible recommendation for one recurring task.** An employee might save money drafting release notes with a smaller model while still needing the current model for debugging. Show what passed, what failed, and how much switching just the eligible task could save. Keep the current model in place when evidence is incomplete.

## What InferMizer does today

| Capability | Implemented | Not implemented |
| --- | --- | --- |
| [Recommendations](../src/engine.js) | Groups evidence by employee, team, task and model pair. By default, requires a cheaper candidate, zero critical failures, at least 40 checks and evidence for a pass rate of 90% or more. | Capability checks and approved model lists. |
| [Dashboard](../src/app.js) | Opens a usage CSV in the browser, explains each decision, tests other quality targets and exports decisions. | Paired outcomes, accounts, access control or shared reporting. |
| [Paired evaluator](../evaluation/README.md) | Scores structured answers from both models against an answer key, offline. Reports shared passes, gains, regressions, shared failures and critical misses. | Running models. |
| [Judge](../judge/README.md) | Grades written answers with another model in both orders, and measures that judge against a person's labels. | Task-specific rubrics. |
| [Gateway](../gateway/README.md) | Compares models on copies of real requests, switches one task gradually and takes traffic back automatically. | Shared use by several computers. |
| [Usage proxy and cost converter](../proxy/README.md) | Optionally records token counts for one user's Responses API calls. Prices them with user-supplied rates, separating cached input. | Verified live Codex compatibility, multi-user attribution or billing reconciliation. |

The [savings planner](../src/planner.js) estimates evaluation overhead and fallback costs. The [rollout module](../src/rollout.js) gives advice on gradual switches. These are projections. Actual post-switch costs require separate measurements.

For example, 95 passes in 100 checks gives a lower bound of 88.8%, so the engine withholds the recommendation. A 99/100 result clears the threshold at 94.6%.

**Main gap:** the evaluator counts regressions, but its CSV carries only candidate totals. The dashboard can therefore recommend a switch without showing what the candidate lost. Neither tool can tell whether the examples represent typical work or whether a switch produced actual savings. The [demo guide](demo.md) shows the current workflow.

## What four products already offer

| Product and source | Documented behavior | Implication for InferMizer |
| --- | --- | --- |
| [LiteLLM spend tracking](https://docs.litellm.ai/docs/proxy/cost_tracking) and [tag controls](https://docs.litellm.ai/docs/proxy/reject_clientside_metadata_tags) | Tracks spend across keys, users and teams. Administrators can restrict attribution tags to key metadata. | Connect costs to verified team membership. An employee label alone cannot authorize a report. |
| [Microsoft Foundry model router](https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/model-router-how-it-works#how-a-request-is-routed) | Filters candidates by availability and capabilities such as function calling and structured outputs. Routing modes then trade off quality and cost. | A cheaper model with a high pass rate may still lack a required feature. Check compatibility before ranking savings. |
| [Amazon Bedrock intelligent prompt routing](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-routing.html) | Uses a fallback model and predicted quality differences within a model family. AWS lists application-specific performance feedback as a limitation under “Considerations and limitations.” | Evaluate actual workload examples alongside both models. Keep the current model as the fallback. |
| [LangSmith evaluation types](https://docs.langchain.com/langsmith/evaluation-types) and [experiment comparisons](https://docs.langchain.com/langsmith/compare-experiment-results) | Supports reference checks, pairwise comparisons, and inspection of individual improvements and regressions against a baseline. | The offline report already counts gains, regressions and shared failures. Show them beside each recommendation and let reviewers inspect the cases. |

## Proposed future work

Each row lists only what remains to be built.

| Priority | Change | Acceptance check |
| --- | --- | --- |
| 1 | Carry the evaluator's four outcome counts into the dashboard. Link approved, de-identified cases to both model versions and a versioned rubric, and separate unresolved cases. | A candidate passes 99 of 100 checks but loses one critical case that the current model passed. The switch is already blocked. The dashboard must also show the regression and the failed case. |
| 2 | Record required capabilities and the approved model list for each task. Require an explicit match before considering the cost. | A candidate without tool calling earns no projected savings for a tool-dependent workflow, even at 100% observed quality. |
| 3 | Separate single-user imports from organization reporting. Bind pseudonymous IDs to trusted membership, aggregate by team and restrict individual detail to the employee. | Changing a submitted team label cannot move spend across teams or expose another person's task history. |
| 4 | Distinguish estimated savings from observed costs after adoption. Version the price sheet and reconcile evaluation and fallback spend with actual usage. | Reconcile a fixed workload against an actual bill. Trace each estimate to its price version. If prices are missing, label the estimate unavailable instead of rejecting the whole batch. |

## Scope and limits

Reviewed public vendor documentation on 27 December 2026. The comparison covers routing, cost attribution and evaluation. It does not establish vendor performance, feature exclusivity or achievable savings. The implementation status comes from this repository's code and documentation on the same date. The priorities are design proposals. Before automating any switch, compare the recommendation against independent human review on representative, consented examples.
