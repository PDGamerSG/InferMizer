# Codex usage proxy

This optional, single-user adapter observes completed OpenAI Responses API calls. It does not classify prompts, judge output quality or generate recommendations. Use it only for approved workloads. A live run sends the complete request to OpenAI and incurs normal API charges.

## Local setup

Use Node 22+ and two separate environments. Keep the upstream key out of the Codex environment and repository. Set these variables in the proxy environment through your secret manager or shell.

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY` | Upstream API key for an authorized OpenAI project |
| `INFERMIZER_PROXY_TOKEN` | Separate random client secret, 32–256 URL-safe characters |
| `INFERMIZER_EMPLOYEE` | Pseudonymous employee label |
| `INFERMIZER_TEAM` | Team label |
| `INFERMIZER_TASK` | Task label for this session, such as Code review |

Run `node proxy/index.js` from the repository root to explicitly start the listener. It binds only to IPv4 loopback on port 8787. Stop it with Ctrl+C. The client secret grants spending access via the running proxy. Keep it private.

Give the Codex client only the same `INFERMIZER_PROXY_TOKEN`. Use the following settings in a dedicated Codex configuration, with an API model ID available to your project.

```toml
model_provider = "infermizer"
model = "<your-supported-model-id>"
web_search = "disabled"

[features]
enable_request_compression = false

[model_providers.infermizer]
name = "InferMizer"
base_url = "http://127.0.0.1:8787/v1"
wire_api = "responses"
env_key = "INFERMIZER_PROXY_TOKEN"
requires_openai_auth = false
supports_websockets = false
```

See the [Codex gateway guide](https://learn.chatgpt.com/docs/enterprise/connect-to-a-gateway) and [configuration reference](https://learn.chatgpt.com/docs/config-file/config-reference).

## Output and limits

Standard output contains newline-delimited JSON. The date is UTC at completion. Session labels stay fixed until restart. An example record follows.

```json
{"date":"2026-12-27","employee":"user-22","team":"Product","task":"Code review","model":"test-model","inputTokens":24,"cachedInputTokens":4,"outputTokens":9,"reasoningTokens":3}
```

Cached input and reasoning output are subsets of the respective totals. Missing detail counts default to zero. Keep these records private. Costs, candidate pricing and independent quality checks are still needed for the dashboard CSV.

- Accepts uncompressed JSON `POST /v1/responses` only. No WebSockets, model discovery, compaction endpoints, subscription sign-in or multi-user access control.
- Uses a fixed HTTPS destination and rejects redirects. Forwards the request body and successful JSON or SSE bodies unchanged, including tool calls. The proxy replaces request headers, strips upstream headers except content type, and substitutes generic errors.
- Observes completed JSON responses or [response.completed events](https://developers.openai.com/api/reference/resources/responses/streaming-events#responsecompleted). No prompt, response content, ID or credentials are written to usage output. Malformed data, incomplete calls and individual events or JSON responses above 4 Mi characters can be omitted from measurements. Requests time out after ten minutes. This is not a billing ledger.
- Run `node --test proxy/proxy.test.js` for simulated transport checks. These tests use no network or API credentials. Live Codex compatibility has not been verified.

## Convert usage to a dashboard CSV

Use one proxy instance per employee, team and task at a time. A shared instance assigns the same labels to every request, so it cannot distinguish users or workloads. Restart with new labels when switching tasks. The converter accepts one team per employee. Use labels of 1–80 characters with no surrounding whitespace, control characters or initial `=`, `+`, `-` or `@`.

Create a private JSON file such as `local-data/rates.json` with your own rates in USD per million tokens. Use the exact model identifiers observed in the usage events. Each source model must specify a distinct, smaller candidate with its own rates. Here is the shape with fictional prices.

```json
{
  "test-model": { "input": 2.5, "cachedInput": 1, "output": 8, "candidate": "small" },
  "small": { "input": 1, "cachedInput": 0.5, "output": 3 }
}
```

Save the proxy's stdout privately as `local-data/usage.ndjson`. After capture, run this conversion from the repository root. Use a fresh output filename to avoid overwriting an existing file.

```sh
node proxy/cost.js local-data/rates.json < local-data/usage.ndjson > local-data/usage.csv
```

The converter counts one request per line. Combine only non-overlapping logs. Each CSV row groups a UTC day, employee, task and current model. Costs use uncached input, cached input and output separately. Reasoning tokens are already included in output. Each group rounds once to six USD decimal places.

The candidate estimate assumes the same token counts and cache hits as the original model. It excludes provider-specific extras and changes in behavior. Missing quality evidence produces zero checked, passed and critical counts. Add actual independent evaluation results before expecting any recommendations. The converter reads the whole input in memory, so split large logs by day.
