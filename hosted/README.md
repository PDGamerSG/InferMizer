# Hosted site and live demo

One small server for the public site. It serves the static pages and runs the real [gateway](../gateway/README.md) inside itself with invented models, requests and prices. It needs no key and never calls a model provider.

```sh
node hosted/index.js
```

Open `http://127.0.0.1:8790/live.html`.

On the page a visitor can start a switch, see a refused switch, override it, take traffic back and break the smaller model for three minutes. The gateway makes every decision. Each switch ends after 30 minutes. The page also shows what another policy would decide and when a test has paid for itself.

When no server answers, the page shows a recorded run. Run `node hosted/record.js` to record it again after a change to the demo or the approval rule. It takes about a minute.

## What the server accepts

| Address | Purpose |
|---|---|
| `GET /api/live/state` | Counters, evidence, live switches and the rollout log |
| `GET /api/live/pairs` | The last 200 answer pairs, in the format the judge page opens |
| `POST /api/live/act` | One of `promote`, `force`, `rollback`, `break` or `repair` |
| `GET /healthz` | Health check |

- **No visitor text:** the server accepts only a known action and a known task.
- **Separate gateway:** the gateway listens on the local address only. Its tokens are created at each start and never leave the server.
- **Limits:** requests are limited per address and in total. Invented traffic flows only while somebody watches.
- **Shared state:** all visitors see and control the same demo. A restart begins it again.

## Deploy

[render.yaml](../render.yaml) describes the service for Render. `HOST=0.0.0.0` makes it public. If another site forwards `/api/live/` to this server, list that site in `PUBLIC_ORIGINS`. The public site does this with the rewrite in [vercel.json](../vercel.json).
