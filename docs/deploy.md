# Deploying a demo

The API is one container plus PostgreSQL with the `pgvector` extension. Any platform that runs a
Docker image and offers such a database works. This repository ships a ready
[Render Blueprint](../render.yaml), because Render can build the `Dockerfile` and create the database
from one file, and both have a free plan.

Nothing here has been deployed yet: creating the account and the services is up to the repository
owner.

## Render, step by step

1. Sign in to [Render](https://render.com) with the GitHub account that owns this repository.
2. **New > Blueprint**, pick this repository, keep the branch `main`. Render reads `render.yaml` and
   lists two resources: the web service `rag-document-assistant` and the database `rag-db`.
3. Confirm. Render creates the database, builds the image and starts the API. On startup the API runs
   its migrations, which include `CREATE EXTENSION IF NOT EXISTS vector`; if the database cannot
   create the extension, the deploy fails with that message in the service logs.
4. Open the service's **Environment** tab and copy `API_KEYS` and `METRICS_TOKEN`. Both were generated
   by Render (random 256-bit values) and are never in the repository.
5. Check the deployment from your machine with the same smoke test CI runs against the Docker image:

   ```bash
   BASE_URL=https://<your-service>.onrender.com API_KEY=<API_KEYS value> \
   METRICS_TOKEN=<METRICS_TOKEN value> node scripts/smoke.ts
   ```

   It uploads one fictitious manual from `data/corpus/`, asks one question the manual answers and
   one it does not, and checks `/metrics` with the token.

PowerShell equivalent of step 5:

```powershell
$env:BASE_URL = "https://<your-service>.onrender.com"
$env:API_KEY = "<API_KEYS value>"
$env:METRICS_TOKEN = "<METRICS_TOKEN value>"
node scripts/smoke.ts
```

## What the Blueprint sets, and why

| Setting | Value | Reason |
| --- | --- | --- |
| `healthCheckPath` | `/health/live` | Same choice as the Dockerfile: a database outage should not restart a process that recovers by itself. |
| `API_KEYS` | generated | The server refuses to start without keys; a generated value never sits in Git. |
| `METRICS_TOKEN` | generated | On a public URL `/metrics` would otherwise leak traffic and route names to anyone. |
| `AI_PROVIDER` | `fake` | No paid key needed; answers are extractive sentences from the documents. |
| `RATE_LIMIT_PER_MINUTE` | `30` | Lower than the default 60, because a demo key may end up in a shared link. |
| `MAX_UPLOAD_MB` | `10` | The free database holds 1 GB; smaller uploads keep one visitor from filling it. |

To answer with Gemini, add `GEMINI_API_KEY` in the Environment tab and change `AI_PROVIDER` to
`gemini`. Documents uploaded with the fake provider must be uploaded again, because embeddings from
different models are kept apart (see README, Storage).

## Limits of the free plan

From Render's [free plan page](https://render.com/docs/free), read on 2026-12-24:

- a free web service spins down after 15 minutes without traffic, and the next request waits about
  one minute while it starts again;
- a free Render Postgres database has 1 GB of storage and **expires 30 days after creation** (then a
  14-day grace period before deletion). For a demo that should stay online, move the database to a
  paid plan or point `DATABASE_URL` at another PostgreSQL with `pgvector`.

## Anywhere else

The image needs only environment variables (see [.env.example](../.env.example)):

- `DATABASE_URL` for a PostgreSQL that allows `CREATE EXTENSION vector`;
- `API_KEYS`, at least 24 characters each;
- `METRICS_TOKEN` whenever the port is reachable from the internet;
- `PORT` if the platform assigns one (the server reads it; default 3000).

Point the platform's health check at `/health/live` and its readiness or traffic check, if it has a
separate one, at `/health/ready`.
