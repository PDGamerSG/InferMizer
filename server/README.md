# Team storage

InferMizer runs in a browser and needs no database. This optional part lets a company keep usage and decisions for several teams in Postgres, for example on [Neon](https://neon.com). A Neo4j graph can be added to find related work.

**There is no web login yet.** This is a command line for a trusted operator. Anyone who has the database address can act as any tenant. The separation of tenants protects against mistakes in code, not against someone who holds that address. The user name you pass is checked against the member list, but nobody proves that it is theirs.

## Set up

You need Node.js 22 or later.

```sh
cd server
npm install
```

1. Create a Neon project. Copy two addresses: the direct one for setup and the pooled one (its host contains `-pooler`) for daily work.
2. Set these variables. Keep them out of Git.

| Variable | Value |
| --- | --- |
| `DATABASE_ADMIN_URL` | Direct address with the owner role. Only `migrate`, `tenant` and `member` use it. |
| `DATABASE_URL` | Pooled address with the user `infermizer_app` and a strong password that you choose. Setup creates this role. |
| `INFERMIZER_PSEUDONYM_KEY` | At least 32 random characters. It turns employee labels into pseudonyms. If you lose it, later imports create new people. |
| `INFERMIZER_TENANT`, `INFERMIZER_USER` | The tenant ID and your user name |

End both addresses with `sslmode=verify-full`.

3. Create the tables, a tenant and its owner:

```sh
node cli.js migrate
node cli.js tenant --name "Example company" --owner you
```

Do not create the app role in the Neon console. Roles made there can bypass the separation of tenants, and the program refuses them.

## Use it

```sh
node cli.js import ../local-data/usage.csv
node cli.js recommendations --days 30
node cli.js decide WORKLOAD_ID move
node cli.js erase "User A"
node cli.js retain --days 180
```

- An import uses the same CSV as the dashboard. Values replace stored values for the same day, person, task and current model. Importing a file twice changes nothing. Rows that are missing from a new file stay.
- Recommendations use the dashboard's own calculation, so the figures are equal.
- A move needs evidence that passes the default rule. Otherwise give `--reason`, which is stored with the decision. Each decision keeps a copy of its evidence.
- Run `retain` on a schedule. Nothing is deleted automatically.

## Save gateway results

```sh
node cli.js gateway ../local-data/gateway
node cli.js switches --days 30
node cli.js savings --days 30
```

The [gateway](../gateway/README.md) keeps 30 days of counts and forgets the results of a model when its name points to another one. Save them here to keep the proof for every switch.

- `gateway` reads the data folder of a gateway, also while it runs. Run it at least once a day. Sending the same files again changes nothing. Use `--source` to tell several gateways apart.
- `switches` shows who or what moved traffic, when, and why. The app role cannot change or delete these entries.
- `savings` uses the gateway's own estimate: the average price of the old model's answers, minus the real cost. It needs 20 priced answers from both models.
- Results of two models behind the same name stay separate.

## Add the graph

Postgres is always the source of truth. The graph is a copy that you can delete and rebuild. Everything above works without it. Its answers help you decide what to look at first. They never count as evidence for a switch.

Create a database in [Neo4j Aura](https://neo4j.com/product/auradb/), then set `NEO4J_URI`, `NEO4J_PASSWORD`, and if needed `NEO4J_USERNAME` and `NEO4J_DATABASE`.

```sh
node cli.js graph rebuild
node cli.js graph traits "Refund reply" "customer text,amounts"
node cli.js graph fallback Large Medium
node cli.js graph peers WORKLOAD_ID
node cli.js graph affected Medium
node cli.js graph next
```

| Question | Command |
| --- | --- |
| Which colleagues already moved a similar task to this candidate? | `peers` |
| What depends on this model, directly or because another model falls back to it? | `affected` |
| Which check would help the most other workloads? | `next` |

Two tasks are similar when they share at least half of their traits. You set the traits. Without them, only the same task matches.

Changes wait in Postgres until Neo4j has saved them. If Neo4j is not available, the command still saves your change, exits with code 3 and tells you to run `graph sync` later.

## Privacy

- Stored: pseudonyms, team, task and model names, daily totals, decisions, gateway results and an audit log. Gateway results hold no people, not even a pseudonym. Not stored: employee labels, prompts and answers. Do not put personal details into team or task names or into reasons.
- A pseudonym is still personal data, because someone with the key can link it to a person.
- The graph holds no employee, not even a pseudonym.
- `erase` deletes a person's workloads, usage and decisions, and removes them from the graph. Their pseudonym stays on a block list, so that an old file cannot bring them back.
- Old copies can remain in database history and backups. After you restore one, run `erase` again for everyone erased since then. Keep that list outside the database.
- `retain` also deletes people without recent usage, together with their decisions, and older gateway counts. The log of switches stays.
- The app role can add to the audit log but cannot change or delete entries. The database owner can. Export the log if you need stronger proof.

Employee usage data can fall under labour and data protection law. Get legal advice before you use it for staff.

## Tests

With Docker running:

```sh
npm test
```

The tests start Postgres 18 and Neo4j in temporary containers named `infermizer-test-*` and remove them afterwards. `TEST_POSTGRES_IMAGE` and `TEST_NEO4J_IMAGE` select other images.

## Limits

- Tested with local databases. Not yet tested on Neon, on Aura or through Neon's connection pooler.
- An import has at most 50,000 rows and 8 MiB.
- If the pseudonym key is changed, existing people no longer match new imports or erasure requests.
- One tenant's graph is rebuilt in a single transaction, which needs memory. 5,000 workloads took about 2 seconds on a laptop.
