# Gateway

The gateway runs on your computer between an application and its model provider. It returns the current model's answer, then copies some requests to a smaller model and compares the results. When the evidence supports a switch, you can give the smaller model a share of live traffic. If that model starts to fail, the gateway takes the share back.

## Try it without a key

```sh
node gateway/demo.js
```

The demo uses invented models on this computer and takes a few seconds. It shows copied traffic, a refused and an accepted promotion, an incident, an automatic rollback and a gradual switch.

## Run it

1. Copy [example.json](example.json) to `local-data/gateway.json`. Replace the providers, model IDs and prices. Prices are USD per million tokens.
2. Set each provider key in the environment variable named by `keyEnv`. A provider without `keyEnv` is called without a key.
3. Set `INFERMIZER_GATEWAY_TOKEN` for applications and a different `INFERMIZER_ADMIN_TOKEN` for whoever controls routing. Each needs 32 to 256 URL-safe characters.
4. Start it:

```sh
node gateway/index.js local-data/gateway.json
```

Point an OpenAI-compatible client at `http://127.0.0.1:8788/v1`, with the gateway token as its API key and a model name from the config. Add these headers so that a request can be measured and routed:

| Header | Meaning |
| --- | --- |
| `x-infermizer-employee`, `x-infermizer-team`, `x-infermizer-task` | Labels of up to 80 characters. Send all three or none. Use pseudonyms. Percent-encode text that is not plain English letters. |
| `x-infermizer-shadow: off` | Do not copy this request. |

Requests without labels are only forwarded. The reply header `x-infermizer-model` names the model that answered.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `timeoutSeconds` | 120 | Longest silence from a provider |
| `providers.*.streamUsage` | true | Ask for token counts on copied streams. Turn it off if the provider rejects `stream_options`. |
| `shadow.sample` | 0.1 | Share of labelled requests to copy |
| `shadow.candidates` | none | Models to compare with each current model |
| `shadow.workers`, `shadow.queue` | 4, 200 | Limits on copies in progress and waiting. Extra copies are dropped. |
| `shadow.dailyCapUsd` | 5 | Limit on the cost of copies per UTC day |
| `shadow.storeAnswers` | false | Save prompts and answers to `pairs.jsonl` for review |
| `rollout.steps` | 10, 25, 50, 100% | Shares of a gradual switch |
| `rollout.requests`, `rollout.stepSeconds` | 50, 60 | Least traffic and time for each step |
| `rollout.errorRate`, `rollout.latencyRatio` | 0.05, 1.5 | Limits for the smaller model. A ratio of 0 turns the time limit off. |
| `rollout.split` | sticky | `sticky` keeps each person on one model. `random` decides per request. |
| `policy` | 40 checks, 90% | Evidence needed for a promotion |

Unknown settings are errors.

## Test an Indian-language model

[sarvam.json](sarvam.json) compares your current model with Sarvam 105B, which targets Indian languages. Replace the first provider and set `SARVAM_API_KEY`. The configuration follows Sarvam's documentation, but nobody has run it with a real key yet.

- **Price:** a price can be in another currency. Set `currency`, `usdPerUnit` (the value of one unit in USD) and, for an offer, `until`. After that day the cost is unknown and cannot support a switch. Sarvam lists ₹10 and ₹25 per million tokens as an introductory price until the end of 2026, without GST. Check the [price list](https://docs.sarvam.ai/api/getting-started/pricing) and the exchange rate before you use the file.
- **Reasoning:** this model reasons by default, and those tokens are charged as output. `settings` turns that off. It can set `reasoning_effort`, `max_tokens` and `temperature` for any model.
- **Languages:** the [judge](../judge/README.md) reports each script separately. If a task passes in English but fails in Devanagari, the failing result counts for the whole task. Hindi and Marathi share a script and are not told apart. Hindi written in Latin letters counts as Latin.
- **Terms:** read the provider's rules on training, retention and use of outputs for testing before you send company data.

## Control API

Send `Authorization: Bearer <admin token>`. Browser pages are refused.

| Route | Purpose |
| --- | --- |
| `GET /api/status` | Counters, copy spend and active routes |
| `GET /api/scorecards` | Automatic results per task and model pair |
| `GET /api/rollouts` | The last 200 log entries |
| `POST /api/evidence` | `{task, current, candidate, cost, candidateCost, checked, passed, critical}`, with costs in USD micros |
| `POST /api/promote` | `{task, current, candidate}`, with optional `evidence`, `override` (a reason) and `split` |
| `POST /api/rollback` | `{task, current}`, with an optional `reason` |

A promotion needs evidence that passes the same rule as the dashboard. An `override` skips the rule and records the reason. Live errors, slow answers and newer supplied evidence can still end that route.

## How it decides

- Automatic checks see failed calls, a different tool, broken JSON and exact matches. Any other pair is unscored and counts as not passed until reviewed evidence is supplied.
- If the smaller model fails before it sends anything, the current model answers instead. The failure counts only if the current model could answer.
- Each result on live traffic is judged at once. A step moves on after enough healthy requests and time.

## Files

Everything is in `dataDir`: `budget.json`, `scorecards.json`, `routes.json`, the append-only `rollouts.jsonl`, and `pairs.jsonl` when answers are stored. The files hold labels, so protect them like other company data. `pairs.jsonl` also holds full prompts and answers. It is not encrypted and is never deleted for you.

## Limits

- Only chat completions are supported. The gateway accepts connections from this computer only.
- Labels come from the application and are not verified.
- Once a person's traffic moves to the smaller model, those requests are no longer compared. At 100%, only errors and response times are watched. Keep supplying evidence.
- The daily cap covers copies, not live traffic. It assumes at most 4,096 output tokens when a request sets no limit.
- A stream that breaks after it has started cannot fall back. The connection is closed, so the application sees an error.
- Run one gateway per data folder. Live counts start again after a restart. Saved routes and spend remain.
- A sticky split is uneven when few people use a task.
