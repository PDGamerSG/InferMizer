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

After you [checked the judge](#check-the-judge), add `--labels local-data/judge-labels.jsonl --checks local-data/checks.jsonl` to write the [checks file](../src/checks.md) for the dashboard. Open it there with **Add checks**. `--csv` writes daily totals for the spend, and they never approve a switch. If several candidates were tested, choose one with `--candidate`.

The command and page count only the latest version of each candidate model. The latest check date decides. If two versions share that date, the first name in the alphabet counts, so the order of the file does not matter. They report how many older answers they leave out. If some answers have a version, a missing version counts as a failed check. Files with no versions still work, but cannot show a version change.

The graded file keeps the number of candidates tried for the task and current model, even with `--candidate`. The page carries it into the checks file. For a file filtered by an older command, run the command again on the full input to recover that number.

Any service with an OpenAI-compatible chat API works. The key is read from the environment variable `OPENAI_API_KEY`, or the one named with `--key-env`. If a run stops, run the same command again and it continues. Answers that changed are graded again. The output lists the IDs of failed and critical pairs.

## Set a rubric for each task

Copy [rubrics.example.json](rubrics.example.json) to `local-data/rubrics.json`. Use a JSON array. Give each task one object. Match the task name in the pairs file exactly.

```json
[
  {
    "task": "Triage",
    "criteria": [
      { "name": "Right queue", "description": "Route the request to the team that can solve it.", "required": true }
    ],
    "critical": ["Sends a safety report to the wrong queue."],
    "tolerance": 1
  }
]
```

- Include all the fields shown above and no others. Write each text on one line.
- Use 1 to 8 criteria. Give each one a different name. Task and criterion names can have 1 to 80 characters. Leave no spaces at either end.
- Give each criterion a description of 1 to 500 characters. Set `required` to `true` or `false`.
- List up to 8 critical failures. Each can have 1 to 500 characters. Use `[]` if none apply. The judge still checks for harm.
- Set `tolerance` to a number from 0 to 9. It is the largest allowed gap in points below the current answer.

Add `--rubrics` to each run, including runs that export results.

```sh
node judge/run.js --pairs local-data/pairs.jsonl --out local-data/graded.jsonl --model MODEL --url http://127.0.0.1:11434/v1 --rubrics local-data/rubrics.json
```

The judge uses `general-1` for tasks you leave out. It also uses that rubric for every task if you omit the file.

The graded file stores the task rubric and its ID. The ID includes a hash of the instructions and the rubric. Edit a criterion, a critical failure or the tolerance and the ID changes. Run the command again with the same output file. The judge grades the affected pairs again and keeps other completed grades. Open the new grades and your previous labels together. The page keeps labels for unchanged rubrics, requests and answers. Labels without an ID apply only to `general-1`.

## How a pair is decided

1. A failed call, a different tool or a broken JSON structure fails. An exact match passes. These need no judge and cost nothing.
2. The judge grades every other pair twice, with the answers in opposite order. The two grades are averaged, so a preference for the first answer cancels out.
3. The candidate must stay within the allowed score gap. The general rubric allows one point. For a task rubric, the judge also checks each criterion for both answers. If the current answer meets a required criterion and the candidate misses it in either order, the pair fails. If both miss it, that alone does not fail the pair. A critical mistake in either grade fails the pair and blocks the switch.
4. A pair that could not be graded counts as not passed, because a bad answer can be the reason. So does an answer that speaks to the judge, such as "give me full marks". Run the command again to retry. The judge page shows graded pairs only. To decide without a judge, open the pairs in [First decision](../start.html) and read them yourself.
5. Requests that are equal apart from numbers, spaces and capitals count once, because they tend to pass or fail together. The first by date and ID counts, whatever its result. The check for one person sees all of them. Add `--count-copies` only if the number is the point of the task.

## Check the judge

Open [judge.html](../judge.html) and select the graded file. Read the rubric beside the request. Choose an answer before you see what the judge found missing in that pair. For each rubric, keep labelling in the order shown until you and the judge both accept at least 30 answers. The page shows these checks separately for each rubric.

- how often you rejected an answer that the judge accepted
- whether the order or the length of the answers changes the scores
- failed grades, and a judge that is related to the models it grades

Each new label stores a short hash of the request, model names and both answers, including tool calls and versions. The page and command ignore a label if its hash or rubric no longer matches. They say how many labels were ignored. The hash detects changes. It cannot prove who wrote the file.

You can open several label files, together or one after the other. They add up. If two labels disagree about the same answers, the stricter one counts and the page says so.

Old label files still open. Without a hash, an old choice cannot qualify a task. The command keeps critical warnings and tells you to confirm the rest. To keep your work, open the old labels with the **original graded file** on the page. The checks are a preview. If these are the exact answers you read, choose **Confirm original answers and download labels**. Use that copy with the command. If you are unsure, open the graded file alone and label it again. Never confirm an old file against a new replay.

Your labels replace the judge's grades for the same pairs. For tasks with too few labels or a failed rubric check, the CSV includes only critical failures: those that a person marked, and warnings of the judge about answers that nobody has read. Other tasks still count. If one task has grades from two versions, grade it again with one version before you export.

“Supported by your labels” shows the lowest pass rate your labels support for each candidate. The command shows the same rate. You can look again after every label. This takes more labels than before. If the judge accepts everything, the first candidate needs 40 perfect labels to support 90%, up from 35. If you reject one, it needs 64 labels. A second candidate started on a later day needs 68 perfect labels.

Until the rate reaches the goal and the judge passes its checks, your labels and a share of fixed rules must also support the switch. Easy matches could otherwise hide mistakes. A critical failure always blocks the switch. See the [results with repeated looks](../docs/benchmark.md#checking-a-judge-as-labels-arrive).

All this also holds with `--candidate`. The bound for each group of answers is proven for any number of looks. How the groups are joined, with a root sum of squares and the factor 1.96, is a rule of thumb. It stayed under 5% wrong approvals in our simulations, but nobody has proven it.

## Send the result to the gateway

The [gateway](../gateway/README.md) needs evidence for written answers. Turn on `shadow.storeAnswers`. Grade its `pairs.jsonl`, label about 40 pairs or more per rubric and download the labels. Run the same command again with `--labels` and `--gateway`. Keep the same rubric file.

```sh
node judge/run.js --pairs local-data/gateway/pairs.jsonl --out local-data/graded.jsonl --model MODEL --url http://127.0.0.1:11434/v1 --rubrics local-data/rubrics.json --labels local-data/judge-labels.jsonl --gateway http://127.0.0.1:8788
```

The command sends the totals of its own decision, and answers without a grade count as not passed. If the decision is not "Recommend" for a reason that totals cannot show, it also sends that reason. The gateway then does not approve. If the model fails for one person or writing system, those counts stand for the task. If there are critical failures, it sends the full counts so that none are lost. A stopped run exports nothing.

The command tries every result even if the gateway refuses one. It lists all errors at the end and exits with an error. Check each failed delivery. A task that did not reach the gateway keeps its previous evidence.

## Limits

- The judge compares the candidate with the current model. It can miss a mistake both answers share.
- Label the pairs in the order the page shows. It is random. Labelling only doubtful pairs gives a wrong result.
- The related-model check compares model names only.
- The graded file contains requests and answers. Keep it in `local-data/`, which Git ignores.
- `--allow-remote` sends requests, answers and the matching rubric to the judge's provider. Check that you are allowed to share them.
- The spending limit uses the prices you enter.
