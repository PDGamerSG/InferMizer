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

1. Copy [example.json](example.json) to `local-data/gateway.json`. Replace the providers, model IDs and prices. The names under `models` are your own. If you come from First decision, use the names that you typed there, and put the provider's name in `model`. Prices are USD per million tokens.
2. Set each provider key in the environment variable named by `keyEnv`. A provider without `keyEnv` is called without a key.
3. Set `INFERMIZER_GATEWAY_TOKEN` for applications and a different `INFERMIZER_ADMIN_TOKEN` for whoever controls routing. Each needs 32 to 256 URL-safe characters. This command makes one: `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.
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
| `rollout.errorRate`, `rollout.latencyRatio` | 0.05, 1.5 | Limits for the smaller model. The time limit compares the time in which 95% of answers arrive. A difference of 200 milliseconds or less never ends a switch. A ratio of 0 turns the time limit off. |
| `rollout.split` | sticky | `sticky` keeps each person on one model. `random` decides per request. |
| `rollout.recheck` | 0.02 | Share of requests that also go to the old model after a complete switch, to notice worse answers |
| `policy.minimum`, `policy.threshold` | 40, 0.9 | Evidence needed for a promotion |
| `policy.copies` | `one` | Requests that differ only in numbers count once. `each` counts all of them, for tasks where the number is the point |
| `policy.evidenceDays` | 30 | The newest counted check must be less than this many days old. Applies to copies and supplied reports. |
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

Each check belongs to the two models that answered. For each model the gateway hashes the provider address, model ID, fixed settings, dropped fields, limit field and version named in the reply. The first version that a reply names says what already answered, so it changes nothing. Evidence that names another version ends then. Every later change of the name starts the checks again. The hash keeps private settings out of the files. Provider keys are excluded.

Changing any of these fields starts the checks again. Earlier passes and failures no longer count. A change of version raises an alert. Traffic returns to the current model and any override ends. Resending the same totals does not make them new. A critical block stays with the task and the two configured names.

The price is separate. A new price ends old cost measurements and supplied costs. Quality checks stay.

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

### Tell the gateway about a no

First decision, the judge and the offline scorer write their decision into the checks file. This command tells it to the gateway:

```sh
node gateway/ctl.js statement --checks ~/Downloads/checks.jsonl
```

- **A no stops a running switch at once.** It stays after a restart, a rollback, new checks, a new price or a new version.
- **It ends** when the same kind of writer exports a newer file that says yes, or when a person uses `clear` with a reason and `--writer`. A serious mistake ends only with `clear`. The reply names what was lifted and what still stands.
- **A yes starts nothing.** It is no evidence. The gateway still needs its own checks before a switch.
- **Not yet** is no statement. If answers are still unread or too few, or a price is missing, the command sends nothing. An earlier no stays.
- The time of the export decides, not the order of sending. An older file changes nothing. If the clock of the exporting computer is ahead, a no counts from now and a yes is refused.
- An `--override` covers the statements that were known when the switch started, and no later ones.

An older version of the gateway does not know these entries and refuses to start with a log that holds one. To go back to it, set another `dataDir`, and send new checks and every known failure there.

### Read answers each week

The gateway notices failed calls, slow answers and broken formats. It cannot see that a free text got worse. A person must read some answers.

1. Set `shadow.storeAnswers` to `true` before you start. Without it, no text is kept.
2. During the steps, `shadow.sample` decides how many requests get both answers. After a complete switch it is `rollout.recheck`. The default of 2% gives 25 answers a week only from 1,250 requests a week. With 350 a week, use at least 0.08.
3. Each week, open `pairs.jsonl` from the data folder in step 3 of [First decision](../start.html), together with your saved work. The page counts new answers only once.

An automatic way back because of errors or bad answers also ends the evidence. The next switch then needs new checks from a later day. A way back by hand or because of slow answers keeps it.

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
| `GET /api/rollouts` | The last 200 rollout decisions, including refusals and clears |
| `POST /api/evidence` | `{task, current, candidate, cost, candidateCost, checked, passed, critical}`, with costs in USD micros. Optional `compared`: how many candidates were tested for this task, if the gateway did not see them all. |
| `POST /api/clear` | `{task, current, candidate, reason}`. Accepts that a critical failure is solved and deletes the old evidence. |
| `POST /api/statement` | `{task, current, candidate, writer, says, made}`, with `reason` for a no and optional `serious` |
| `POST /api/promote` | `{task, current, candidate}`, with optional `evidence`, `override` (a reason) and `split` |
| `POST /api/rollback` | `{task, current}`, with an optional `reason` |

Optional fields for supplied evidence are as follows.

- `newest` gives the UTC date of the newest check in YYYY-MM-DD form. The gateway counts from the start of that day. Without it, the first receipt sets the clock.
- `oldest` gives the UTC date of the oldest check in the same form. It is needed after an automatic rollback or a proven failure.
- `digest` is SHA-256 in hex over the sorted answer hashes. The judge also marks which answers a person read, so more labels can end its hold. A repeated digest or pair of checked and passed counts cannot extend the lifetime of a report. Equal counts can count again with a new digest and a date. A refused report can be corrected and sent again.
- `version` must match the candidate version the provider names once known.
- `hold` gives a reason in 1 to 200 characters. The status shows this text. A held report can reject a model, block it or end a switch. It can never approve a switch. Removing the text and sending the same checks again cannot lift the hold.

An automatic rollback ends both copied and supplied evidence. There is one exception: slow answers say nothing about whether they are right, so a rollback for slowness keeps the checks. A person starts the switch again, from the first step. So do a model change, a proven quality failure and expiry. A manual rollback keeps the checks. The gateway remembers earlier totals and digests across restarts. Send new checks after a reset. A dated report must be from a later UTC day than the reset. After an automatic rollback or a proven failure, a good report also needs `oldest`, the UTC date of its oldest check, and that day must be later too. One new check can so never bring the old ones back. The reply names the day in `after`, and the judge then sends only the newer checks by itself. Bad news counts in any case. The log orders resets. If the clock ran ahead, the last reset on or before today supplies the date limit. A critical failure still blocks even if the report is old.

The gateway checks permission again before sending traffic. When costs need new measurements, the switch pauses at zero traffic while copies collect prices. The status explains the pause. An override needs a reason and applies only to that switch.

These rules protect the evidence.

- **No moving quality window.** While fresh checks arrive, quality counts from the first comparison of the two models. Copies expire when the newest counted comparison reaches `policy.evidenceDays`. Repeated questions do not refresh it. A clear drop in the last 30 days still blocks.
- **No hidden person.** A switch moves a task for everybody. If the candidate clearly fails for one person, the task is not ready, however good the total is. The gateway stores a code for the person here, not the label.
- **Enough prices.** The gateway checks prices for the last 30 days with comparisons. Both prices must be known for at least 40 pairs and 80% of answered pairs in those days. Otherwise the cost is unknown. Supplied savings cannot overrule a measured loss or an expired price.
  If either price changes, quality checks stay. The gateway reports `Cost unknown` until enough new pairs have both prices or a new report brings costs with a `newest` date after the price change. Measured prices take priority. This also applies to changes in the currency, exchange rate, cached input, attachment price or last day of an offer, and to older files without a price record. Live savings start again with the new prices.
- **No new start by a filter.** The period in the workspace chooses which spend to show. Quality always comes from all days in the file.

Replacing a batch, clearing a critical failure or changing a model starts a new set of checks. Each new start needs stronger evidence. This applies to copies and supplied results. The gateway keeps the highest number of candidates reported. Check the clock if it says that evidence comes from the future.

Testing more candidates raises the bar for later evidence. A report for one candidate cannot stop a healthy switch to another. When checks show a candidate misses the target, only one copy in twenty still goes to it. This leaves more of the daily cap for the others.

An `override` needs a reason. It covers known failures, including a critical block, for that switch alone. Good checks leave it in place. New bad evidence, a model change or `clear` can end it. Live errors and slow answers still count. Only `clear` with a reason removes a critical block.

## How it decides

- If only the candidate hits the token limit, it fails. If both answers hit the limit the pair is ungraded. It gives no support and is no known failure. Automatic checks also see failed calls, a different tool, broken JSON and exact matches. Any other pair is unscored and counts as not passed until reviewed evidence is supplied.
- The same question asked again is one check, even with other spaces or capital letters.
- A critical failure stays until an operator clears it. Newer good results do not undo it.
- A critical grade from `gradePair` blocks in the same way as a critical report.
- A copy refused with status 401, 402, 403, 404 or 429 is a problem of the setup or the account, such as a rate limit. It appears in the status and does not count as a bad answer.
- If the smaller model fails or has nothing to say before it sends anything, the current model answers instead. The failure counts only if the current model could answer. Status 400, 413 and 422 never count, because a client can cause them.
- Someone who leaves before the first word counts as an error of the model they waited for.
- At the last step the current model has no traffic, so its last measured response time stays the reference.
- After a complete switch, `rollout.recheck` sends some requests to the old model as well. If the newest answers clearly fail more often than the policy allows, traffic goes back. That task and model pair need new checks before another switch.
- Each result on live traffic is judged at once. A step moves on after enough healthy requests and time.

## Files

Only one gateway can use a `dataDir`. A second one does not start, because of the file `gateway.lock`. The lock of a gateway that no longer runs is taken over. Protect the files like other company data. They include task and model names, operator reasons and hold text. When enabled, `pairs.jsonl` holds full prompts and answers without encryption. Set `shadow.retentionDays` to remove old pairs.

**Back up `rollouts.jsonl`.** At startup the gateway reads it from the first line. It rebuilds routes, checks after a switch, supplied evidence, starts, critical blocks and overrides. It records refused and repeated reports and why evidence ended. An incomplete last line can be discarded. An unreadable complete line stops startup and the error names the line. Every line has a running number. A missing beginning, a missing or repeated line, an empty file and lines of another gateway stop the start as well. While the gateway runs, it pauses candidate traffic if another program changes or shortens the log. So never rotate it. Restore the log from a good backup. Losing the only log can lose blocks and reset history.

On the first upgrade the gateway imports an old `routes.json` once. It leaves that file alone. Older files lack the full model identity. The import keeps blocks, used reports and earlier starts. Old approvals require fresh checks. Once the log has state, the gateway ignores `routes.json`.

The gateway checks counters against the last log event that concerns them.

| File lost or out of date | What happens |
| --- | --- |
| `scorecards.json` | The log holds the facts of the last 500 compared answers of each pair, without any text. The gateway counts them again, also after a hard kill. If more are missing, that pair needs fresh checks. |
| `costs.json` | Live savings for affected rows start again. |
| `versions.json` | The latest reported versions come from the log. |
| `budget.json` | The logged spend includes outstanding reservations. Losing the file gives no extra budget. |
| `alerts.json` | Alert history can be lost. The gateway checks current causes again. |

The gateway writes changes before using them. Blocks and rollbacks take effect at once. If the log cannot be written, candidate traffic and copies stop. Status shows `logWritable: false` and a `cannot write` alert explains the pause. The gateway retries pending stops and blocks in order. Keep it running until the disk is fixed. A crash before a retry can lose a change that never reached the log. The answer to a report then says `saved: false`, and the judge asks you to send it again.

Known limits:

- **The log grows.** A request that a candidate answers adds about three lines and 570 bytes. A log of 100,000 lines was read in 0.1 seconds at the start. Nothing shortens it yet.
- **A cut at the end is not noticed.** If the last lines are gone, the log looks like one that ended earlier.
- **Some checks must be made again.** A paused switch that ends drops the copies it had counted. A judge result with fewer labels, sent again after an approval, ends the evidence, and only new answers restore it.
- **Logs from before December 31, 2026.** Their old lines have no number. The first line that this version writes stores how many there are. A cut before that goes unnoticed.
- **Two spellings of one task.** `Refund` and `refund` are one task. It has the first name that the gateway saw. Requests, reports and commands under another spelling use its checks, blocks and switch. Model names must match exactly. If a log from before December 31, 2026 holds both, the gateway does not start and says so. Keep that folder, set another `dataDir`, and send new checks and all critical failures there.
- **A switch approved with fewer than about 40 labels.** Since December 31, 2026, a judge needs more labels. If you send the same labels again, the result is now on hold or too weak, and the switch ends. The old answers then count as seen. Label more answers before you send anything again. If the switch has ended already, collect new answers.
- **No way back to an older version.** An older gateway writes lines without a number, and then this one refuses the log. Keep a copy of the folder before you upgrade.
- **A power loss was not tested.** The gateway writes each line at once, but does not force it to the disk. The last lines can be lost.
- **A block belongs to the pair of names in the config.** The same model under a second name has no block. Do not configure one model twice.
- **A provider that switches between two version names** starts the checks again each time. Such a model never collects enough evidence. An override works only until the name changes again.
- **A repeated question counts once here, with its first answer.** The workspace uses the average of all answers. The check for one person sees every answer, and after a complete switch every compared answer counts.
- **The clock.** A step back of up to 10 minutes changes nothing. A larger one pauses candidate traffic until the time of the last check is reached, or new checks arrive.

## Limits

- Only chat completions are supported. The gateway accepts connections from this computer only.
- Labels come from the application and are not verified.
- During a switch, requests that the smaller model answers are not compared. After it, only a small sample is.
- Automatic checks cannot grade free text, so a worse text after a switch is noticed only through supplied evidence. The status shows how many checks have no grade.
- The daily cap covers copies, not live traffic. It assumes at most 4,096 output tokens when a request sets no limit.
- A stream that breaks after it has started cannot fall back. The connection is closed, so the application sees an error.
- Request counters in the status start again after a restart. A crash can lose the last second of counter writes. The affected rows may need new checks.
- A sticky split is uneven when few people use a task.
