# Compare models on recorded requests

Use Node.js 22 or later. Replay sends each selected request to each candidate. It uses the answer in the file as the reference. You do not need to start a gateway. Replay never runs tools or changes live traffic.

## Try it offline

This uses an invented parcel lookup. It sends nothing and writes no files.

```sh
node replay/run.js --traces replay/samples/openai.jsonl --config gateway/example.json --task-from metadata.task --candidates small --dry-run
```

## Run a comparison

1. Put a log export in `local-data/`. Check that you may use its contents. Remove secrets from the source first. Leave out any request that would change when you remove them.
2. Copy the [gateway config](../gateway/example.json) to `local-data/gateway.json`. Set the provider URLs, model IDs, settings and prices. Prices are USD per million tokens. Give each candidate a different name. Check that none points to the recorded model, even through another alias.
3. Run the command below with `--dry-run` first. Check the hosts, sample sizes, skipped lines and highest cost. Set the keys named by the candidate providers in the environment before you send requests.

```sh
node replay/run.js --traces local-data/logs.jsonl --config local-data/gateway.json --task-from metadata.task --candidates small,medium,local --limit 60 --max-usd 2 --out local-data/pairs.jsonl
```

Only localhost, 127.0.0.1 and ::1 work by default. Add `--allow-remote` only if you may share the requests with **all** listed hosts. Providers receive the conversation, tool definitions and generation settings. They do not receive the recorded answer, person or tracing metadata. A conversation may itself name people or contain earlier answers.

## Check the new model first

A new model can refuse what the old one accepted. This was one of the most common surprises in 21 public reports from September to December 2026, in 8 of them: a refused `temperature` ([1](https://github.com/mem0ai/mem0/issues/7417), [2](https://github.com/AtomicBot-ai/atomic-agent/issues/1554)), a refused `max_tokens` ([3](https://github.com/Significant-Gravitas/AutoGPT/pull/17581), [4](https://github.com/masterytv/masterytv/pull/68)), or [16 of 40 empty answers](https://github.com/BuntingLabs/mundi.ai/issues/31) because the model used the token limit to think.

```sh
node replay/run.js --traces local-data/logs.jsonl --config local-data/gateway.json --task-from metadata.task --candidates small --preflight
```

The preflight sorts all usable requests by kind: settings, tools, format and turns. It sends up to 3 examples of each kind to each candidate and compares nothing. It names each kind that is refused, comes back empty or stops at the token limit, with the provider's own words. If those words repeat your request, they stay hidden. The command fails until every kind works, so a script can stop there.

Two settings in the [gateway config](../gateway/README.md) solve most refusals: `drop` leaves out a setting, and `limitField` renames the token limit. The answers change with them, so compare the answers afterwards.

A few examples can miss a rare problem. During the comparison, an empty or cut answer counts as a failure.

## Read the logs

Replay detects each record. Use `--format` to choose a reader. The [samples](samples/) show the same invented call in each format. Use one JSON object per line, a JSON array or a JSON export. Keep the file small enough to fit in memory.

| Format | What to include |
|---|---|
| [pairs](samples/pairs.jsonl) | The gateway's messages and current answer. A plain text pair works as saved. For tools or extra settings, include the full original chat body in `request`. Older gateway files flatten tool history and omit definitions. Replay skips calls it cannot restore. |
| [openai](samples/openai.jsonl) | A Chat Completions `request` and a complete `response` with one choice. Use the response creation time or supply `date`. |
| [litellm](samples/litellm.jsonl) | Spend logs with `messages` and `response`, or the original body in `proxy_server_request.body`. Logs with only token totals cannot be replayed. |
| [langfuse](samples/langfuse.jsonl) | Observations of type `GENERATION` with input messages, output, model and model parameters. A list under `data` or `observations` works too. Include tools in the input body. |
| [otlp](samples/otlp.json) | OTLP JSON spans under `resourceSpans[].scopeSpans[].spans`. Include GenAI input and output messages, model and any system instructions and tool definitions. Use structured attributes or JSON strings. |

- Use `--task NAME` for one task. Use `--task-from metadata.task`, `tags.queue` (for a tag like `queue:Returns`), `trace.name` or `model` to split the file. With no option, replay looks for `task` or `metadata.task`. It skips records without a task. Use short task and model names that are safe to print.
- Set `INFERMIZER_PSEUDONYM_KEY` to at least 32 random characters if the export names people. The [connector rule](../connectors/README.md#keys) uses the format name, person ID and optional `INFERMIZER_TENANT`. Records without a person share the label Anonymous.
- Include a date and the recorded cost. Replay reads `costMicros`, `cost_usd`, LiteLLM spend or Langfuse total cost. Otherwise it uses recorded token counts and the recorded model's price in the config. It skips a missing cost when it cannot calculate one. The judge needs costs on both sides.
- Use complete text and function calls. Replay skips cut or masked text, incomplete tool history, missing schemas, media, several choices and unsupported request settings. It reports the line and reason. No reader can spot content or options silently left out by an exporter. Check the source settings before relying on the result.

## A real run

One run on 31 December 2026 replayed 48 invented support tickets on a model with 3.4 billion parameters on a Mac. The recorded answers were the right ones, written by hand. It took 19 seconds. 41 of 48 answers matched and 7 chose another queue, among them two security reports. The result was "More samples needed". A second start of the same command sent nothing again.

## Sample, cost and restart

Replay removes duplicate requests within each task. It orders the requests by a hash with a fixed seed and takes up to `--limit` per task (default 60). It compares every selected request with every candidate until it reaches the spending limit. Candidate settings in the config take precedence. The default output ceiling is 4,096 tokens if neither source sets one.

The default limit is $2 for the whole run. The gateway reserves the highest call cost before each send, even when several workers run together. It uses the request size in bytes as an input token bound and the output token limit. The estimate relies on correct prices and providers that respect these bounds. Check for extra fees. Set `shadow.workers` in the config to control concurrency.

Run the same command again to continue. Raise `--max-usd` to allow more total spend. Keep the pairs file and its `.started` and `.budget` files together. A changed sample, price or destination needs a new output path. A timeout or interruption may still cost money. Replay keeps the reservation and records a failure instead of retrying. If a successful reply lacks usage, the pair uses the full reservation as an upper bound and sets `costUpperBound`.

Files have mode 0600. The pairs contain unencrypted prompts, tool details and answers. Keep them private. Delete the run files together when you finish.

## Read the result

The list shows recommended candidates first, then larger estimated savings per 1,000 calls. Each comparison uses the same successful calls for both costs. Failed calls count against quality. The median measures the candidate's reply time. A lower cost alone does not show that a model is good enough.

Replay uses the gateway's decision rule. Requests that differ only in numbers count once, unless you add `--count-copies`. The check whether a candidate fails for one person sees all of them. Exact matches can pass. A wrong tool, broken JSON or failed call can fail. An answer that differs from the recorded one, such as other words or another category, needs a grade from a judge or a person. Until then it counts as not passed, because the recorded answer can be the wrong one. By default a recommendation needs lower cost, no critical errors, at least 40 cases and evidence of a pass rate of at least 90%.

Replay also checks each person across all days. If known failures show that the model falls below the target for one person, it fails for the task. This check gives ungraded answers the benefit of the doubt. They still cannot help the model win approval.

For each task, replay divides the error allowance of 0.05 by the number of planned model comparisons. With six candidates and one reference, each confidence sequence uses 0.05 / 6. This Bonferroni correction covers repeated checks and selection among candidates, even when candidates share requests. It assumes representative, independent cases over time. It does not cover new experiments chosen after seeing results. The other pages keep their usual single-comparison rule.

Open the file in [pairs.html](../pairs.html). For written answers, choose a separate judge. Replace MODEL with its local name.

```sh
node judge/run.js --pairs local-data/pairs.jsonl --out local-data/pairs.jsonl.graded.jsonl --model MODEL --url http://127.0.0.1:11434/v1
```

[Check the judge](../judge/README.md) with your own labels on [judge.html](../judge.html). Agreement with the recorded answer does not prove either answer is correct.
