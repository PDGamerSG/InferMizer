# Usage connectors

Fetch what each person spends on each model from a vendor, and write the CSV file that the [dashboard](../app.html) and the [team storage](../server/README.md) read. There is nothing to install.

**Not tried with a real account yet.** The requests follow the vendors' documentation from December 2026. The tests use a local server with invented replies.

```sh
node connectors/run.js --source anthropic --from 2026-12-01 --to 2026-12-20 --map local-data/map.json --out local-data/usage.csv
```

Both dates are included. Days are UTC. The file is written only after every report has arrived, and an existing file is never replaced.

## Keys

Set the key as an environment variable. It is sent only to the vendor's fixed address and is never printed. Give it an expiry date and use it for nothing else.

| Source | Variable | Least powerful key |
|---|---|---|
| `anthropic` | `ANTHROPIC_ANALYTICS_KEY` | Enterprise organization: a key with only `read:analytics`. Console organization: an Admin key. That key can also manage members, so protect it well. |
| `openai` | `OPENAI_ADMIN_KEY` | An organization Admin key with only Usage API read access |
| `litellm` | `LITELLM_KEY`, `LITELLM_URL` | A key with the `proxy_admin_viewer` role. The address needs https, except on this computer. |

`INFERMIZER_PSEUDONYM_KEY` must hold at least 32 random characters. Every person becomes a code such as `p-3f9a62c1d07be845`. Names and email addresses from the vendor are not kept. A code is still personal data, because someone with the key can link it to a person.

Use the same key as the team storage, and set `INFERMIZER_TENANT` to its tenant ID. Then `node server/cli.js erase "openai:user-abc"` finds the same person. The label is always the source, a colon and the vendor's user ID.

## Map file

No vendor knows which task a request belongs to. You state it in a JSON file. Start from [map.example.json](map.example.json).

- **`tasks`** gives a task and a team to an ID. Use one API key or project per task where you can.
  - Anthropic: API key ID or workspace ID
  - OpenAI: API key ID or project ID
  - LiteLLM: request tag, key hash or team ID. Tags are best when one key serves several tasks.
- **`candidates`** names the smaller model to compare for each current model. Write the current model exactly as the vendor does.
- **`prices`** are USD per million tokens: `input`, `output`, `cachedInput`, `cacheWrite` (short) and `cacheWriteLong`. A missing price that is needed stops the command and is named.

Usage without a task appears as "Unlabelled" with no candidate, so it is never recommended. The command lists the IDs that are missing from your file. Enterprise organizations at Anthropic get no key or workspace IDs, so all their usage is unlabelled.

## What the numbers mean

**Current cost** is the vendor's charge after discounts where the vendor states one for that person, key and model. Otherwise it is calculated from your prices, and the command says for how many requests. LiteLLM calculates its costs itself.

**Candidate cost is only an estimate.** It is the price of the same number of tokens on the smaller model. The real cost can differ:

- Another model can split the same text into more tokens. The difference can be 30% or more, even between models of one vendor.
- Another model can write longer or shorter answers, or reason before it answers.
- Some models cost more per token for long prompts. Daily totals do not show the length of a prompt.
- Your discounts, batch prices and other service levels can differ. Audio and images can have their own prices.

**Checks are always zero**, because no vendor knows whether an answer was good. The dashboard therefore shows "More samples needed". Test the smaller model with the [gateway](../gateway/README.md) and the [judge](../judge/README.md) first.

## Limits

- **Late data:** Anthropic's data can be up to a day late and can change afterwards. The command warns when it is incomplete. OpenAI does not state its delay.
- **History:** Anthropic starts on 1 January 2026 and keeps about a year.
- **Left out:** Anthropic requests under a paid commitment, because a switch would not lower that bill. Also failed requests and requests that LiteLLM answered from its own cache.
- **Included elsewhere:** web search stays in both costs, because a smaller model would search as well.
- **One team per person:** the dashboard allows one. A person with several teams appears in the team with the highest cost.
- **Size:** the dashboard reads at most 50,000 rows. Fetch fewer days if the command says so.
- **OpenAI:** only text generation is read, not embeddings, images or audio transcription.

Employee usage data can fall under labour and data protection law. Get legal advice before you use it for staff.
