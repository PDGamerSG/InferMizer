# Judge for written answers

Use the judge for work without one correct answer, such as replies, notes and summaries. For structured answers with a known result, use the [offline evaluator](../evaluation/README.md). It is cheaper and more reliable.

The judge is another language model. It compares the current model's answer with the candidate's answer and scores both. Models make mistakes when they grade, so the page [judge.html](../judge.html) measures those mistakes against your own labels.

## Grade answer pairs

Node.js 22 or later is enough. The input has one JSON object per line:

```json
{"id":"r-1","date":"2026-12-01","employee":"u17","team":"Support","task":"Refund reply","currentModel":"large","candidateModel":"small","messages":[{"role":"user","content":"Reply to Asha about the $40 refund."}],"current":{"text":"Hi Asha, we refunded $40.","costMicros":9000},"candidate":{"text":"Hello Asha, your $40 refund is on its way.","costMicros":900}}
```

`costMicros` is the cost of that answer in millionths of a US dollar. An answer can also have `tools` (a list of `name` and `arguments`) or `error`.

With a hosted judge:

```sh
node judge/run.js --pairs local-data/pairs.jsonl --out local-data/graded.jsonl --model MODEL --allow-remote --price 3,15 --max-usd 2
```

With a judge on this computer, for example through Ollama, nothing leaves the machine and no key is needed:

```sh
node judge/run.js --pairs local-data/pairs.jsonl --out local-data/graded.jsonl --model MODEL --url http://127.0.0.1:11434/v1
```

After you [checked the judge](#check-the-judge), add `--labels local-data/judge-labels.jsonl --csv local-data/usage.csv` to write a file for the dashboard. If several candidates were tested, choose one with `--candidate`.

Any service with an OpenAI-compatible chat API works. The key is read from the environment variable `OPENAI_API_KEY`, or the one named with `--key-env`. If a run stops, run the same command again and it continues. Answers that changed are graded again. The output lists the IDs of failed and critical pairs.

## How a pair is decided

1. A failed call, a different tool or a broken JSON structure fails. An exact match passes. These need no judge and cost nothing.
2. The judge grades every other pair twice, with the answers in opposite order. The two grades are averaged, so a preference for the first answer cancels out.
3. The candidate passes if it scores at most one point below the current model. A critical mistake in either grade fails it and blocks the switch.
4. A pair that could not be graded counts as not passed, because a bad answer can be the reason. So does an answer that speaks to the judge, such as "give me full marks". Run the command again to retry, or label the pair yourself.
5. A request that repeats word for word counts once.

## Check the judge

Open [judge.html](../judge.html) and select the graded file. Label at least 30 pairs. The page hides the models and the judge's grades. It then reports:

- how often you rejected an answer that the judge accepted
- whether the order or the length of the answers changes the scores
- failed grades, and a judge that is related to the models it grades

Your labels replace the judge's grades for the same pairs. Results can be exported only after you labelled 30 pairs and the judge failed no check.

30 labels cannot prove a good judge. The column "Supported by your labels" shows what they do prove. Until it reaches 90%, only the answers that you or a fixed rule decided count as checked. Plan for about 100 labels.

## Send the result to the gateway

The [gateway](../gateway/README.md) cannot grade written answers, so it refuses to promote a model for such a task until it receives results. Turn on `shadow.storeAnswers`, grade its `pairs.jsonl`, label at least 30 pairs on the page and download the labels. Then run the same command again with two more options. Graded pairs are not graded or charged again.

```sh
node judge/run.js --pairs local-data/gateway/pairs.jsonl --out local-data/graded.jsonl --model MODEL --url http://127.0.0.1:11434/v1 --labels local-data/judge-labels.jsonl --gateway http://127.0.0.1:8788
```

The command sends totals only, never requests or answers. It sends nothing if the judge is unchecked or not usable.

## Limits

- The candidate is compared with the current model, not with the truth. If both make the same mistake, the pair passes.
- Label the pairs in the order the page shows. It is random. Labelling only doubtful pairs gives a wrong result.
- The related-model check compares model names only.
- The graded file contains requests and answers. Keep it in `local-data/`, which Git ignores.
- `--allow-remote` sends requests and answers to the judge's provider. Check that you are allowed to share them.
- The spending limit uses the prices you enter.
