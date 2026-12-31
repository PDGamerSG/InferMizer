# Team storage

InferMizer runs in a browser and needs no database. This optional part lets a company keep usage and decisions for several teams in Postgres, for example on [Neon](https://neon.com). A Neo4j graph can be added to find related work.

People use it on a web page. It opens without a sign-in form and shows sample data. Members open a private link once, and their device then shows the team's data. A trusted operator sets it up on the command line.

**Protect the database address.** Anyone who has it can act as any tenant and any member, because the command line does not ask who you are. The separation of tenants protects against mistakes in code, not against someone who holds that address.

## Quick setup

This prepares an empty database, one company and its first owner.

1. Create a project in Neon. Choose the region next to your web server. Copy the connection string of the owner role.
2. Run this from the main folder. It asks for the connection string and does not show or save it.

```sh
npm ci --prefix server
node server/setup.js --company "Example company" --owner you --origin https://team.example.com
```

3. Start the web server with the settings that it saved in `local-data/team.env`, or paste them into your host. [render.yaml](render.yaml) describes the server for Render.
4. Open your private link. This device then stays signed in.

The free plans of Neon and Render are enough for a trial. The free Render server sleeps after 15 minutes without a visitor and needs about a minute to wake up.

## Set up by hand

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

## Web page

```sh
export INFERMIZER_WEB_ORIGIN=https://team.example.com
node cli.js invite --user you
npm start
```

`invite` prints a private link for the first owner. The owner invites everybody else on the page. The server also needs `DATABASE_URL` and `INFERMIZER_PSEUDONYM_KEY`, and never `DATABASE_ADMIN_URL`. To try it on your own computer, use `http://localhost:8795` as the address.

| Role | Can do |
| --- | --- |
| Viewer | Read usage, recommendations, decisions, switches and savings |
| Admin | Also import usage, record decisions and see the member list |
| Owner | Also invite, change and remove members, and read the activity log |

- **No sign-in form:** the address opens the workspace with sample data for everybody. Team data appears only on a member's device. There is no user name to type and no password.
- **Links:** each works once, for 48 hours. Whoever uses it first becomes that member, so send it in a private message.
- **More devices:** "Add a device" on the team page makes a link for another device of the same person. It works once, for 15 minutes.
- **Lost device:** an owner creates a new link. All devices of that person are signed out at once. If the only owner loses every device, run `invite` again.
- **Signed-in devices:** they stay signed in for a year, or until 90 days pass without use. Anyone who can use the unlocked device can see the team's data, so lock your screen and use "Sign out" on a shared computer. A changed role or a removed member takes effect with the next request.
- **Workspace:** the page opens the usual [workspace](../app.html) with the stored data. People appear as codes.

Settings: `PORT` (8795), `HOST` (127.0.0.1) and `INFERMIZER_ADDRESS_HEADER`, the header in which your proxy names the visitor: `cf-connecting-ip` behind Cloudflare or on Render, or `x-forwarded-for` behind a single proxy that adds the address at the end. It is needed to limit floods per visitor. Leave it out without a proxy. The server speaks plain HTTP, so put a proxy with HTTPS in front of it. Each process counts requests for itself, so several processes allow more requests per visitor.

## Use it

```sh
node cli.js import ../local-data/usage.csv
node cli.js recommendations --days 30
node cli.js decide WORKLOAD_ID move
node cli.js erase "User A"
node cli.js retain --days 180
```

- An import uses the same CSV as the dashboard. Values replace stored values for the same day, person, task and current model. Importing a file twice changes nothing. Rows that are missing from a new file stay.
- A row without checks updates the costs and keeps the stored checks. An import that would remove a critical failure is refused. If the failure was recorded by mistake, use `import FILE --replace-critical`. The audit log notes it.
- The team storage keeps daily totals. They can reject and block, and they never approve. Where totals alone would pass, the status is "Totals only".
- So every move needs `--reason`. It is stored with the decision. Read the checks in the workspace first. Each decision keeps a copy of its evidence.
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

- Sent: a usage CSV that an admin imports. On the web it may hold only codes in place of the names of people. The page checks this and sends nothing if it finds a name, and the server refuses such a file as well. The command `import` on the server's own computer still takes names and replaces them before it saves anything. Files that are opened in the workspace or on another page are not sent.
- Stored for access: the names of members, and hashes of links and sessions.
- Stored: pseudonyms, team, task and model names, daily totals, decisions, gateway results and an audit log. Gateway results hold no people, not even a pseudonym. Not stored: employee labels, prompts and answers. Do not put personal details into team or task names or into reasons.
- A pseudonym is still personal data, because someone with the key can link it to a person.
- The graph holds no employee, not even a pseudonym.
- `erase` deletes a person's workloads, usage and decisions, and removes them from the graph. Their pseudonym stays on a block list, so that an old file cannot bring them back.
- Old copies can remain in database history and backups. After you restore one, run `erase` again for everyone erased since then. Keep that list outside the database.
- `retain` also deletes people without recent usage, together with their decisions, and older gateway counts. The log of switches stays. Critical failures of the deleted days are gone too, and the command says how many. A model that was blocked only by them can qualify again with new checks, so choose a period that is long enough.
- The app role can add and remove members, because owners do that on the page. It cannot create companies.
- The app role can add to the audit log but cannot change or delete entries. The database owner can. Export the log if you need stronger proof.

Employee usage data can fall under labour and data protection law. Get legal advice before you use it for staff.

## Tests

With Docker running:

```sh
npm test
```

The tests start Postgres 18 and Neo4j in temporary containers named `infermizer-test-*` and remove them afterwards. `TEST_POSTGRES_IMAGE` and `TEST_NEO4J_IMAGE` select other images.

## Limits

- A private link is the only proof of who somebody is. There is no second check, and no sign-in through a company account (OpenID Connect or SAML) yet.
- The setup and the web server were tried on Neon through its connection pooler. All other tests use local databases. Aura is not tested yet.
- An import has at most 50,000 rows and 8 MiB.
- If the pseudonym key is changed, existing people no longer match new imports or erasure requests.
- One tenant's graph is rebuilt in a single transaction, which needs memory. 5,000 workloads took about 2 seconds on a laptop.
