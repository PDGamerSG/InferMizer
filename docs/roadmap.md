# Roadmap

InferMizer proves, task by task, whether a cheaper model is good enough, and moves traffic only when the proof holds. This page lists what exists, what comes next and what is still unproven.

## Works today

| Step | Part |
|---|---|
| See what each person and task spends | [Workspace](../app.html), [connectors](../connectors/README.md) for Anthropic, OpenAI and LiteLLM |
| Test a cheaper model | [Answer comparison](../compare.html), [judge](../judge/README.md) with task rubrics, [local models](../local/README.md) |
| Compare models on saved requests | [Replay](../replay/README.md) samples each task and reports quality, cost and speed. A preflight finds requests that a new model refuses. |
| Check the judge | [Label pairs](../judge.html) for each rubric. A change to a rubric needs new labels. Other tasks keep their evidence. |
| Decide | The dashboard checks an absolute target. The [offline report](../evaluation/README.md) also tests how much accuracy a switch could lose. Both tests allow repeated looks. The dashboard warns when a vendor stops a model. |
| Compare rules | [Reproduce six rules](benchmark.md) or replay your own recorded scores in random order |
| Switch and take back | [Gateway](../gateway/README.md) with gradual steps, automatic rollback and measured savings |
| Notice problems | [Gateway alerts](../gateway/README.md#alerts) for automatic rollbacks, quality, savings, expiring prices, copy budgets and file errors. Read them locally or send them to a webhook. |
| Keep the records | [Team storage](../server/README.md) for usage, decisions, switches and savings in Postgres, with private links for members and roles, and an optional Neo4j graph |

## Not proven yet

- No connector has been used with a real vendor account.
- The gateway has been tested with one hosted provider, Sarvam, on invented tasks only. No real switch has been made.
- OpenAI and Neo4j Aura have not been tried with real accounts.
- No company has used the product on its own traffic.
- The benchmark uses invented rates. The replay converter still needs a check on the real archive.

These come before new features, because each one can change the design.

## Next

1. **One real account per connector.** Compare the result with the vendor's invoice for the same days.
2. **One real switch.** Take one task from copies to 100% on a real provider, and compare the measured saving with the estimate.
3. **Shared use.** Sign-in through a company account, one gateway for several computers, and a view of teams without single people.

## Later

- Evidence reports for a security or finance review.
- More languages in the judge checks, each with its own labels.

## Rules that stay

- A person decides on a switch. The gateway only takes traffic back alone.
- Missing evidence never counts as success.
- Prompts and answers stay with the company, unless it chooses to store them.
- Usage data describes people at work. It is for choosing models, not for rating employees.
