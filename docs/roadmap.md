# Roadmap

InferMizer proves, task by task, whether a cheaper model is good enough, and moves traffic only when the proof holds. This page lists what exists, what comes next and what is still unproven.

## Works today

| Step | Part |
|---|---|
| See what each person and task spends | [Workspace](../app.html), [connectors](../connectors/README.md) for Anthropic, OpenAI and LiteLLM |
| Test a cheaper model | [Answer comparison](../compare.html), [judge](../judge/README.md) with a check against your own labels, [local models](../local/README.md) |
| Decide | One approval rule that stays valid however often you look |
| Switch and take back | [Gateway](../gateway/README.md) with gradual steps, automatic rollback and measured savings |
| Keep the records | [Team storage](../server/README.md) in Postgres, with an optional Neo4j graph |

## Not proven yet

- No connector has been used with a real vendor account.
- The gateway has been tested with one hosted provider, Sarvam, on invented tasks only. No real switch has been made.
- OpenAI, Neon and Neo4j Aura have not been tried with real accounts.
- No company has used the product on its own traffic.

These come before new features, because each one can change the design.

## Next

1. **One real account per connector.** Compare the result with the vendor's invoice for the same days.
2. **One real switch.** Take one task from copies to 100% on a real provider, and compare the measured saving with the estimate.
3. **From gateway to storage.** Send scorecards, switches and savings to the team storage, so that the evidence for every decision stays available for an audit.
4. **Shared use.** Sign-in, roles and one gateway for several computers. Show teams or pseudonyms by default, and single people only to those who need it.
5. **Task rubrics.** Let a team describe what a good answer is for each task, and measure the judge again for each rubric.

## Later

- Alerts when quality falls or a price changes.
- Evidence reports for a security or finance review.
- More languages in the judge checks, each with its own labels.

## Rules that stay

- A person decides on a switch. The gateway only takes traffic back alone.
- Missing evidence never counts as success.
- Prompts and answers stay with the company, unless it chooses to store them.
- Usage data describes people at work. It is for choosing models, not for rating employees.
