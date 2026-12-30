# Roadmap

InferMizer collects evidence, task by task, on whether a cheaper model is good enough, and holds a switch back until there is enough. An operator can override it with a reason. It is a prototype: reviews still find faults, and it must not approve a real switch by itself. This page lists what exists, what comes next and what is still unproven.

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

In order of importance. Each line says what would settle it.

| | What is unproven | Why it matters | What would settle it |
|---|---|---|---|
| 1 | That a company saves money with a switch made by InferMizer | It is the reason for the product. All savings so far are invented samples or estimates | One task of one company from copies to 100%, compared with the vendor's invoice |
| 2 | That the rule decides well on real models | The error rates are calculated and simulated. They assume checks that are independent of each other. In a [first test](local-study.md#result) on invented office tasks the rule approved neither of two small local models, which does not show whether it approves a good one in time | [The planned test](coderoute-plan.md) on 2,000 public coding requests, and one good model checked long enough to know its real rate |
| 3 | That people accept the decision and understand its reason | The words were written without a test reader | Five people who do not know the project, each with one minute and one question |
| 4 | That a judge checked with 30 to 100 labels is good enough on real work | No real judge model has been measured against people here | One task with 200 labels from two people, compared with each other and with the judge |
| 5 | That the numbers match an invoice | No connector has been used with a real vendor account | One real account for each connector, for the same days |
| 6 | That the gateway holds in daily use | It has been tested with one hosted provider, Sarvam, on invented tasks, and on one computer | A month of real traffic with a restart, a full disk and a provider failure |
| 7 | That near copies in other words are rare enough | The rule sees only copies that differ in numbers, spaces and capitals | The share of such copies in one real log |
| 8 | OpenAI and Neo4j Aura with real accounts, Safari and Firefox on phones | Untested parts can fail at the first use | One try of each |

## Next

1. **One real switch** in one company, with the invoice beside it. This settles lines 1, 5 and 6.
2. **The planned test on real models.** This settles line 2.
3. **Five first-time readers.** This settles line 3.
4. **Fewer labels for the judge.** Choose which answers a person labels, as [recent work](https://arxiv.org/abs/2611.29416) does.
5. **Shared use.** Sign-in through a company account, one gateway for several computers, and a view of teams without single people.

## Later

- Evidence reports for a security or finance review.
- Images and whole agent runs with several calls.
- More languages in the judge checks, each with its own labels.

## Rules that stay

- A person decides on a switch. The gateway only takes traffic back alone.
- Missing evidence never counts as success.
- Prompts and answers stay with the company, unless it chooses to store them.
- Usage data describes people at work. It is for choosing models, not for rating employees.
