# Gateway

> **Prototype.** Start a switch only after a person has read the answers. Do not rely on the gateway alone to approve it.

The gateway runs on your computer between an application and its model provider. It returns the current model's answer, then copies some requests to a smaller model and compares the results. When the evidence supports a switch, you can give the smaller model a share of live traffic. If that model starts to fail, the gateway takes the share back.

If you already have logs, [replay saved requests](../replay/README.md) to compare several models without starting the gateway.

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

Requests without labels stay on the current model. So do requests with copies turned off, attachments such as images, or more than one answer. This also applies after a full switch. A price for attachments lets the gateway copy them, but the text checks cannot judge the attachment itself. The reply header `x-infermizer-model` names the model that answered. `GET /v1/models` lists the configured names.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `timeoutSeconds` | 120 | Longest wait for a whole reply, for the first part of a stream, and between its parts. Comments that only keep a connection open do not count. |
| `providers.*.streamUsage` | true | Ask for token counts on labelled streams. Turn it off if the provider rejects `stream_options`. |
| `models.*.settings` | none | Fixed `reasoning_effort`, `temperature`, `max_tokens` or `max_completion_tokens` for this model. A length limit here replaces both forms in the request. |
| `models.*.drop` | none | Settings that this model refuses, such as `["temperature"]`. They are left out of every request to it. Tools and formats cannot be left out. |
| `models.*.limitField` | none | `max_tokens` or `max_completion_tokens`, if this model accepts only one of the two names |
| `models.*.price.attachment` | none | Highest cost of one image, audio clip or file. Without it, requests with attachments are not copied. |
| `shadow.sample` | 0.1 | Share of labelled requests to copy |
| `shadow.candidates` | none | Models to compare with each current model |
| `shadow.workers`, `shadow.queue` | 4, 200 | Limits on copies in progress and waiting. Extra copies are dropped. |
| `shadow.dailyCapUsd` | 5 | Limit on the cost of copies per UTC day |
| `shadow.storeAnswers` | false | Save prompts and answers to `pairs.jsonl` for review |
| `shadow.retentionDays` | 0 | Delete stored pairs after this many days. 0 keeps them. |
| `rollout.steps` | 10, 25, 50, 100% | Shares of a gradual switch |
| `rollout.requests`, `rollout.stepSeconds` | 50, 60 | Least traffic and time for each step |
| `rollout.errorRate`, `rollout.latencyRatio` | 0.05, 1.5 | Limits for the smaller model. A ratio of 0 turns the time limit off. |
| `rollout.split` | sticky | `sticky` keeps each person on one model. `random` decides per request. |
| `rollout.recheck` | 0.02 | Share of requests that also go to the old model after a complete switch, to notice worse answers |
| `policy.minimum`, `policy.threshold` | 40, 0.9 | Evidence needed for a promotion |
| `policy.copies` | `one` | Requests that differ only in numbers count once. `each` counts all of them, for tasks where the number is the point |
| `policy.evidenceDays` | 30 | Supplied evidence counts for this long |
| `alerts.webhook.urlEnv` | off | Name of the environment variable that holds the webhook address |

Unknown settings are errors.

## Check a real provider first

```sh
node gateway/check.js gateway/check-sarvam.json --per-minute 12
node gateway/check.js gateway/check-openai.json --max-usd 0.60
```

The command sends 48 invented support tickets through the gateway to one current model and its candidates, and compares each with the right answers. It asks for the key, does not show it and does not save it. It first tries one whole and one streamed answer from each model, and repeats the provider's own explanation if something fails.

- **Limit:** `--max-usd` limits the whole test, 0.25 by default. A request is sent only if its highest likely cost still fits. The prices come from the config file, so check them first.
- **Pace:** `--per-minute` is the number of tasks, and each task calls every model once. With several candidates, stay under your provider's limit.
- **Languages:** [ticket-routing-indian-languages.jsonl](../local/tasks/ticket-routing-indian-languages.jsonl) holds 48 tickets in eight Indian languages. Tasks with a `language` field are also counted by language. No native speaker has reviewed these texts.
- **Your own case:** copy a config, and give labelled tasks with `--tasks`. The [task format](../local/README.md#task-file) is the one for local models.
- **Terms:** some providers restrict testing or comparing their models. Read their terms first. Section 10.5(a) of Sarvam's terms can be read that way, so ask them in writing before commercial use.

## When a provider changes a model

A name such as `small-latest` can point to a new model from one day to the next, and some vendors send requests for an old model to a newer one. Then every earlier check is about a model that nobody uses any more.

The gateway remembers the model named in each reply. A new name raises an alert and starts the checks again. Sending the same checked and passed counts again does not make them new. A critical failure still blocks until you clear it. The next request goes to the current model. This also ends an override.

This works only if the provider tells the truth in the `model` field. A provider that changes a model without a new name stays unnoticed here. The copies after a completed switch can still find worse answers.

## Test an Indian-language model

[sarvam.json](sarvam.json) compares your current model with Sarvam 105B, which targets Indian languages. Replace the first provider and set `SARVAM_API_KEY`. On 28 December 2026 the gateway was tested against Sarvam's API with a real key: whole and streamed answers, fixed JSON forms, token counts and copies all worked. That test used a different first model from the same provider.

- **Price:** a price can be in another currency. Set `currency`, `usdPerUnit` (the value of one unit in USD) and, for an offer, `until`. After that day the cost is unknown and cannot support a switch. Sarvam lists ₹10 and ₹25 per million tokens as an introductory price until the end of 2026, without GST. Check the [price list](https://docs.sarvam.ai/api/getting-started/pricing) and the exchange rate before you use the file.
- **Reasoning:** this model reasons by default, and those tokens are charged as output. `settings` asks it not to. In the real test, `null` did not stop it on written replies, although the documentation says so in one place. The files now use `"none"`, which it gives in another place and which **has not been tried yet**. The provider check shows the tokens spent on thinking and warns if they appear against the config.
- **Languages:** the [judge](../judge/README.md) reports each script separately. If a task passes in English but fails in Devanagari, the failing result counts for the whole task. Hindi and Marathi share a script and are not told apart. Hindi written in Latin letters counts as Latin.
- **Terms:** read the provider's rules on training, retention and use of outputs for testing before you send company data.

## Control it

Set `INFERMIZER_ADMIN_TOKEN`, then use the command line:

```sh
node gateway/ctl.js status
node gateway/ctl.js alerts
node gateway/ctl.js promote --task "Ticket routing" --current large --candidate small
node gateway/ctl.js rollback --task "Ticket routing" --current large
```

`status` also shows what live answers cost and what each switch saved. The saving is an estimate: the average price of the old model's answers to the same task, minus the real cost. It appears after 20 priced answers from both models. A call of the smaller model that breaks off or times out may still be charged, so it counts as one more average call. A refused call is free. The cost of copies is shown separately. Use `--help` for the other commands.

## Alerts

Run `node gateway/ctl.js alerts` with the admin token. Add `--json` for all fields. The gateway lists open alerts first, then the last 200 it resolved. Each alert has an ID, a UTC time, a level, a kind and one sentence with a next step. It includes the task and model names when they apply.

An open alert keeps its ID across restarts. The gateway sends it once when it opens. If the cause goes away and returns, the gateway opens a new alert.

| Kind | When it opens and closes |
| --- | --- |
| rolled back | The guard or gateway ended a switch. A manual rollback does not count. Promoting the same task and model pair again closes it. |
| critical failure | Reviewed evidence reports a critical failure. Use `clear` after you fix it. Good results alone cannot clear it. |
| quality falling | Recent checks after a complete switch meet the rule below. The alert closes on recovery or when the route ends. |
| no saving | A live switch saves zero or costs more. Both models need 20 priced answers each. The alert closes when savings turn positive, become unknown or the route ends. |
| price ends | A model's last price day is at most seven UTC days away or has passed. Update the date or remove the offer and restart. A new date in the warning period gets its own alert. |
| model ends | The vendor stops this model, or sends its requests to another one, within 90 days or already. The [list](../src/retirements.js) covers OpenAI and Google and is copied by hand. Test another model and update the config. |
| model changed | A provider's reply names another model than before under the same configured name. Its evidence starts again. Traffic returns to the current model. The alert closes after a week. |
| budget used | Spending reaches the daily cap or the remaining budget cannot cover a copy. Money held by other workers alone does not count. A new UTC day or a changed cap resets the alert. |
| cannot write | The gateway failed to save a file. The alert closes after it can write each affected file again. |

**Quality rule.** After each comparison, the gateway checks the newest 200 pairs for that switch. It checks for rollback first. If the route stays live, it warns when at least 100 pairs include at least 10 known failures and the failure rate reaches 90% of the allowed rate. At the default 90% pass target, this means 10 failures in 100 pairs or 18 in 200. Ungraded pairs stay in the total and never count as known failures. The warning does not move traffic.

In 10,000 simulated runs of up to 200 independent checks each, 21 runs warned at a 97% pass rate. At 85%, 9,566 runs warned before rollback or the end of the run. These figures apply to the default target. Real checks may depend on each other.

### Send alerts to a webhook

Sending is off by default. Use [the setup form](../setup.html) or add this setting at the top level of the config.

```json
{
  "alerts": { "webhook": { "urlEnv": "INFERMIZER_ALERT_URL" } }
}
```

Set that variable in the gateway's environment. Keep the address secret. Use a separate variable from the provider keys and gateway tokens. Use HTTPS. Only `localhost`, `127.0.0.1` and `[::1]` can use HTTP.

The gateway posts JSON with the alert fields, including `text`. The service sees task and model names. Keep sensitive data out of those names. Alerts omit prompts, answers, employee labels, keys and operator comments.

One worker sends alerts in the background. It ignores redirects and stops each attempt after 10 seconds. After a failure, it waits one second before the second try and three seconds before the last try. Retries keep the same ID. The queue holds 100 waiting alerts in memory. Extra alerts stay local. Closing the gateway cancels delivery and clears the queue. A restart does not resend open alerts.

## Control API

Send `Authorization: Bearer <admin token>`. Browser pages are refused.

| Route | Purpose |
| --- | --- |
| `GET /api/status` | Counters, copy spend, promotion decisions with their counts and reasons, active routes, live cost, savings and the count `openAlerts` |
| `GET /api/alerts` | An `alerts` list with `open` set to true or false for each entry |
| `GET /api/scorecards` | Automatic results per task and model pair |
| `GET /api/rollouts` | The last 200 log entries |
| `POST /api/evidence` | `{task, current, candidate, cost, candidateCost, checked, passed, critical}`, with costs in USD micros. Optional `compared`: how many candidates were tested for this task, if the gateway did not see them all. |
| `POST /api/clear` | `{task, current, candidate, reason}`. Accepts that a critical failure is solved and deletes the old evidence. |
| `POST /api/promote` | `{task, current, candidate}`, with optional `evidence`, `override` (a reason) and `split` |
| `POST /api/rollback` | `{task, current}`, with an optional `reason` |

The optional `newest` field is the UTC date of the newest check, in YYYY-MM-DD form. The gateway counts from the start of that day. Without it, the first receipt sets the clock. A repeated pair of checked and passed counts cannot refresh the clock. A repeated `digest` (SHA-256 in hex over the sorted answer hashes) also identifies the same checks. If you send `version`, it must match the version the provider names for the candidate once known.

An automatic rollback ends both copied and supplied evidence. So do a model change, a proven quality failure and expiry of supplied evidence. The gateway remembers old totals and digests across restarts. Send new checks. A dated report must be from a later UTC day than the reset. A rollback you request keeps the checks. A critical block survives every reset until you clear it with a reason.

The gateway checks permission again before sending traffic. When costs need new measurements, the switch pauses at zero traffic while copies collect prices. The status explains the pause. An override needs a reason and applies only to that switch.

Four things protect this evidence:

- **No moving quality window.** Between resets, quality counts from the first comparison of the two models and not only from the last 30 days, because each new start would be another chance to approve a bad model by luck. A clear drop in the last 30 days still blocks.
- **No hidden person.** A switch moves a task for everybody. If the candidate clearly fails for one person, the task is not ready, however good the total is. The gateway stores a code for the person here, not the label.
- **Enough prices.** The gateway checks prices for the last 30 days with comparisons. Both prices must be known for at least 40 pairs and 80% of answered pairs in those days. Otherwise the cost is unknown. Supplied savings cannot overrule a measured loss or an expired price.
  If either price changes, quality checks stay. The gateway drops the old cost measurements and reports `Cost unknown` until enough new pairs have both prices. Supplied costs cannot fill this gap. This also applies to changes in the currency, exchange rate, cached input, attachment price or last day of an offer, and to older files without a price record. Live savings start again with the new prices.
- **No new start by a filter.** The period in the workspace chooses which spend to show. Quality always comes from all days in the file.

Replacing a batch, clearing a critical failure or changing a model starts a new set of checks. Each new start needs stronger evidence. This applies to copies and supplied results. The gateway keeps the highest number of candidates reported. Check the clock if it says that evidence comes from the future.

A promotion needs evidence that passes the same rule as the dashboard. When several candidates are tested for one task, each needs stronger evidence, and a candidate that comes later needs much more. The gateway counts them by the day of their first check, so configure all of them before you start. When the checks prove that a candidate misses the target, only one copy in twenty still goes to it, and the daily cap serves the others. An `override` skips the rule and records the reason. The reason covers only the checks known at that time. New failures in copies or supplied checks can end the switch. Live errors and slow answers still count. A model change ends the override.

## How it decides

- Automatic checks count a candidate answer cut off at the token limit as a failure, including after a full switch. They also see failed calls, a different tool, broken JSON and exact matches. Any other pair is unscored and counts as not passed until reviewed evidence is supplied.
- The same question asked again is one check, even with other spaces or capital letters.
- A critical failure stays until an operator clears it. Newer good results do not undo it.
- Results belong to a provider address and model ID. If you change what a model name means, its evidence is discarded and its switch ends.
- A copy refused with status 401, 402, 403, 404 or 429 is a problem of the setup or the account, such as a rate limit. It appears in the status and does not count as a bad answer.
- If the smaller model fails or has nothing to say before it sends anything, the current model answers instead. The failure counts only if the current model could answer. Status 400, 413 and 422 never count, because a client can cause them.
- Someone who leaves before the first word counts as an error of the model they waited for.
- At the last step the current model has no traffic, so its last measured response time stays the reference.
- After a complete switch, `rollout.recheck` sends some requests to the old model as well. If the newest answers clearly fail more often than the policy allows, traffic goes back. That task and model pair need new checks before another switch.
- Each result on live traffic is judged at once. A step moves on after enough healthy requests and time.

## Files

The gateway stores its files in `dataDir`. They include `alerts.json`, `budget.json`, `scorecards.json`, `costs.json`, `routes.json`, the append-only `rollouts.jsonl`, and `pairs.jsonl` when answers are stored. The files hold labels, so protect them like other company data. `pairs.jsonl` also holds full prompts and answers. It is not encrypted. Set `shadow.retentionDays` to delete old pairs.

Keep the rollout log when you move a damaged `routes.json` aside. The gateway rebuilds critical blocks from that log. A later `clear` with a reason removes the block. Changing a provider address does not remove it.

If the disk is full, traffic still moves back at once. On restart, a saved switch stays off if the gateway cannot write its state. The gateway writes the missing entry later and counts the failure in the status. A new switch is refused until it can be saved. If the gateway cannot save the alerts file, it keeps changes in memory and tries again. A restart during that failure can lose alerts.

## Limits

- Only chat completions are supported. The gateway accepts connections from this computer only.
- Labels come from the application and are not verified.
- During a switch, requests that the smaller model answers are not compared. After it, only a small sample is.
- Automatic checks cannot grade free text, so a worse text after a switch is noticed only through supplied evidence. The status shows how many checks have no grade.
- The daily cap covers copies, not live traffic. It assumes at most 4,096 output tokens when a request sets no limit.
- A stream that breaks after it has started cannot fall back. The connection is closed, so the application sees an error.
- Run one gateway per data folder. Live request counts start again after a restart. Saved routes, recent comparison results and spend remain. A crash can lose the last second of comparisons, scorecards and costs.
- A sticky split is uneven when few people use a task.
