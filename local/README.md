# Local models

Test whether a model on your own computer is good enough for a task, and what it costs. There is nothing to install except a model runtime: [Ollama](https://ollama.com), LM Studio or a llama.cpp server.

```sh
node local/run.js
node local/run.js --tasks local/tasks/ticket-routing.jsonl --model granite4:micro \
  --current "Large model" --current-price 3,15 --kwh-price 0.09 --csv local-data/usage.csv --checks local-data/checks.jsonl
```

The first command lists the runtimes and models it finds. The second runs every task once, compares each answer with the expected one, measures the power and writes two files for the [dashboard](../app.html): the CSV for spend, and the [checks file](../src/checks.md) for the decision. `--help` lists all options.

## A real result

One run on 27 December 2026, on an Apple M1 Max with 64 GB, with 48 invented support tickets:

| | granite4:micro (3.4 billion parameters) |
|---|---|
| Right answers | 44 of 48, and 2 of the 4 mistakes were critical |
| Decision | **Critical failure**, so no switch |
| Response time | 299 ms at the median, 328 ms at the 95th percentile |
| Power | 43 W for the whole computer |
| Cost per 1,000 requests | $0.0003 for electricity, or $0.029 with the computer |
| Hosted model at $3 and $15 per million tokens | $0.44, estimated from the same token counts |

The local model was much cheaper and still failed: it sent two security reports to the wrong queue. Price alone is not a reason to switch. A second run on 31 December 2026 gave the same 44 right answers. The [landing page](../index.html#real) shows both critical mistakes and offers the evidence as a file.

The computer's share assumes $3,000 over 3 years with 8 busy hours a day. No hosted model was called.

## How it measures

- **Quality:** a wrong answer, a cut answer and a failed call all count as failures. The approval rule is the same as everywhere else.
- **Power:** on a Mac laptop, the average for the whole computer while the model works. macOS publishes it only now and then, so the model repeats the tasks for up to 4 minutes. Other programs are included, so close them first. With an NVIDIA card, only the card is measured. Otherwise give `--watts`.
- **Cost:** electricity, plus the price of the computer with `--hardware-price`. A computer that is mostly idle makes each request dearer, so state `--busy-hours` honestly.
- **Memory:** `--context` limits the context length, 8,192 tokens by default. In one test, the runtime's own default used 13.4 GB and this limit 2.9 GB.

Task text is sent only to this computer. `--allow-remote` permits another address.

## Use it behind the gateway

The [gateway](../gateway/README.md) can compare a local model with a hosted one on copies of real requests. Start from [example.json](example.json). Copy the price that the test prints under "Price for the gateway". It fits requests that look like the tested ones, because a local model costs time and not tokens.

Set `workers` to 1, because one computer answers few requests at once. Set the context length in the runtime itself, because the gateway does not send it.

## Task file

One JSON object per line: `id`, `task`, `prompt` and `expected`. Add `critical: true` where a mistake does harm, and `schema` for an answer with a fixed form. `language` groups the results of the provider check. A text answer must match apart from capitals. A JSON answer must match exactly. Keep private tasks in `local-data/`, which Git ignores.
