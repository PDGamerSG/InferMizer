# Changing InferMizer

InferMizer uses checked answers to decide whether a cheaper model can take over one recurring task. The workspace runs on your computer. This is a prototype. A person must read the answers and decide on a real switch. [README.md]

## Protect the decision

- For one person and one task, a model below the goal must have at most a 5% chance of approval, even with repeated looks. Use independent, representative checks. The limit does not cover a whole team. [README.md, test/engine.test.js, test/evidence-rules.test.js]
- Share that 5% across candidates and versions. Do not let a date filter hide evidence. [src/README.md, test/engine.test.js, test/third-review.test.js]
- By default, require at least 40 checks. They must support at least 9 good answers in 10. The candidate must still cost less after the current model retries failures. [README.md, src/engine.js]
- Only `src/checks.js` reads check records. Only `decide` in `src/engine.js` decides the status, reason and savings. Pages, reports, charts, the judge and replay show its answer. [src/checks.md, src/README.md, test/checks.test.js]
- Only individual checks can approve a switch in the workspace. Daily totals in a CSV or team storage can show spend, reject or block. They never approve. [src/checks.md, server/README.md]
- In the workspace, count near copies once for support, using their average. Count every answer on its day to detect a fall. [src/README.md]
- An unproven judge can stop approval but cannot support it. For each rubric, count at least 30 independent answers that the person and judge both accept. Rejections cannot prove the judge. [src/checks.md, judge/README.md]
- One critical failure always blocks the task for everyone using that model pair. Keep it across files, teams and versions. Later passes cannot erase it. [src/README.md, src/checks.md, test/fifth-review.test.js]
- The gateway counts its own copies and can accept totals from an administrator. It uses the engine's `sequence` and `verdict`. [README.md, src/checks.md, gateway/README.md]
- Act on bad reports at once. Even an old critical report blocks. A report on hold can stop a switch but can never approve one. Repeating a report cannot grant or renew permission. [gateway/routes.js, test/gateway-rules.test.js]
- Recheck permission before routing traffic and after a restart. Require current evidence for these models or an explicit override with a reason for this switch alone. Only `clear` with a reason removes a critical block. [gateway/README.md, test/gateway-rules.test.js]
- Save permissions before using them. If the log cannot be written, stop candidate traffic and copies. Apply blocks and rollbacks at once and report unsaved changes. [gateway/README.md, test/sixth-review.test.js]

- Read [the kinds of faults that came back](docs/fault-kinds.md) before you change how answers are counted. Each kind has a random test. [test/fault-kinds.test.js]

## Where to work

- Root HTML files are the public pages. Start with `start.html` for one task or `app.html` for the workspace. [README.md, DESIGN.md]
- `src/` holds the decision engine, check reader, page logic and styles. [src/README.md, DESIGN.md]
- `assets/` holds the font, icons and landing page libraries. [DESIGN.md, start.html]
- `connectors/` turns vendor usage into a daily CSV. [connectors/README.md]
- `docs/` holds the demo, studies, comparisons and roadmap. [README.md]
- `evaluation/` scores answers against known results and tests approval rules. [evaluation/README.md, docs/benchmark.md]
- `gateway/` copies live requests, moves traffic in steps and rolls back. [gateway/README.md]
- `hosted/` serves the public site and runs the demo with invented models. [hosted/README.md]
- `judge/` grades written answers against a rubric and checks grades against human labels. [judge/README.md]
- `local/` measures a local model's quality, speed, power and cost. [local/README.md]
- `proxy/` records usage from OpenAI Responses calls. [proxy/README.md]
- `replay/` compares candidates on recorded requests without changing live traffic. [replay/README.md]
- `server/` stores team data in Postgres and can copy it to Neo4j. [server/README.md]
- `test/` checks decisions, gateway behaviour and pages. Sample check files live in `test/checks/`. [test/checks.test.js, test/gateway-rules.test.js, test/ui.test.js]
- `.github/` defines the test jobs. [.github/workflows/test.yml]

## Tests and pull requests

- Use Node.js 22 or newer. Run `npm test` at the root. It runs `node --test` without installing packages. [README.md, package.json]
- For a fault, write a test with invented data and assert the correct result. Run it before the repair and see it fail for that fault. Keep the test and run it again after the fix. [test/logic.test.js, test/fifth-review.test.js]
- For example, “a file that was cut is refused” failed at `d17929b` and passed at `d9a18da`. It cuts a file that contains a critical failure and expects the reader to reject it. [test/fifth-review.test.js, src/checks.js]
- For a new checks file example, put a JSONL file in `test/checks/` and its expected result in `test/checks/index.json`. The test also reverses, repeats and splits the file. [test/checks/index.json, test/checks.test.js]
- For storage, have Docker running and the locked dependencies installed in `server/`. Run `npm test` there. It uses temporary Postgres 18 and Neo4j containers. Check for skips if Docker is down. [server/README.md, server/package.json, server/checks/support.js]
- Every pull request runs both the root and storage jobs on Node.js 22. The storage job installs the locked server packages first. [.github/workflows/test.yml]

## Add a public page

- Keep the site free of build and install steps. The landing page has the only third-party scripts. [DESIGN.md, vercel.json]
- Put the HTML at the root. Load `src/theme.css` before the page stylesheet. Keep form controls in the theme and shared helpers in `src/ui.js`. [DESIGN.md, start.html, test/ui.test.js]
- Use plain external scripts in dependency order, without modules. Load globals such as `InferEngine` before their callers, then page logic, then the UI. See `src/start.js` and `src/start-ui.js`. [start.html, src/start.js, test/start-page.test.js]
- Keep the logic independent of the page. Test the actual scripts in HTML order with simple stand-ins for elements. [DESIGN.md, test/start-page.test.js]
- Keep the content security policy. Load local assets only. No inline scripts, event handlers, styles or `style` attributes. Only `live.html` may make requests, and only to its own site. [DESIGN.md, vercel.json, test/ui.test.js]
- Use unique IDs and links to real files. Insert text from usage files as text. [test/ui.test.js, DESIGN.md]
- Check the page at 360 px wide, with the keyboard and with reduced motion. Pair colour with text. [DESIGN.md]

## Write for the reader

- Use short sentences, plain words, sentence case and active voice. Say what happened and what to do next. Explain a rate as “9 of 10”. [DESIGN.md, test/explain.test.js]
- Label sample data. Show the evidence for a saving. Never promise more than the decision supports. [DESIGN.md, test/explain.test.js]

## Keep private data private

- Use pseudonyms. Keep company data, checks and graded answers in `local-data/`, which Git ignores. Even a hash can reveal a short request. [README.md, .gitignore, src/checks.md, judge/README.md]
- Keep keys in environment variables. Check permission before sending requests, answers or rubrics to a remote judge. [gateway/README.md, judge/README.md]
- Report vulnerabilities privately through GitHub Security. Give the file, steps and impact. Never include real requests, answers or keys. [SECURITY.md]
