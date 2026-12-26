# rag-document-assistant

> 🚧 **Work in progress.** See [ROADMAP.md](ROADMAP.md) for what is done and what is next.

An HTTP API that ingests PDF, DOCX and XLSX documents, indexes them in PostgreSQL + pgvector and
answers questions **citing where each answer came from** (document, page or sheet, chunk position).
When the answer is not in the documents, it says so instead of guessing.

A technical summary in Portuguese (architecture, flows, data model, decisions, failure handling) is in
[docs/SYSTEM-DESIGN.pt-BR.md](docs/SYSTEM-DESIGN.pt-BR.md).

Built with Node.js 22, TypeScript and Fastify. Every AI call goes through a provider interface: a
deterministic fake provider keeps tests and CI offline and free, and Gemini is used when
`GEMINI_API_KEY` is set.

## Quickstart

Needs Docker with Compose v2. One command builds the image and starts the API with PostgreSQL +
pgvector, using the offline `fake` AI provider:

```bash
./scripts/quickstart.sh
```

On the first run it writes `.env` with a random API key (`.env` is git-ignored), then runs
`docker compose up -d --build --wait`, which returns once the database and the API report healthy, and
prints ready-to-paste `curl` commands. On Windows PowerShell, without the script:

```powershell
$bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$env:API_KEYS = [Convert]::ToBase64String($bytes)
docker compose up -d --build --wait
```

To use Gemini, add `AI_PROVIDER=gemini` and `GEMINI_API_KEY=...` to `.env` and run the command again.
`docker compose down` stops everything; `docker compose down -v` also deletes the database volume.

What the stack looks like ([`docker-compose.yml`](docker-compose.yml), [`Dockerfile`](Dockerfile)):

```mermaid
flowchart LR
  client[curl / client] -- "API key, 127.0.0.1:3000" --> api["api: Node.js 22, non-root"]
  api -- "SQL + vector search" --> db[("db: PostgreSQL 17 + pgvector, volume pgdata")]
  api -. "only with AI_PROVIDER=gemini" .-> gemini[Gemini API]
```

- The image is built in two stages: TypeScript is compiled in the first, and the second holds only
  `dist/` and production dependencies, running as the unprivileged `node` user.
- The container health check calls `/health/live`, not `/health/ready`, so a database outage does not
  make Docker restart a process that would recover by itself once the database is back.
- The API port is published on `127.0.0.1` only, because `/metrics` has no key; the database port is
  not published at all.
- CI runs this exact quickstart on every push (job `docker-smoke`), then
  [`scripts/smoke.ts`](scripts/smoke.ts) checks the running container over HTTP: health routes,
  `401` without a key, upload, a cited answer, a refusal and `/metrics`. The same script can check any
  deployment: `BASE_URL=... API_KEY=... node scripts/smoke.ts`.

### Deploying a demo

[`render.yaml`](render.yaml) is a Render Blueprint for the API and its database, with generated
secrets and the offline provider. Steps, settings and free-plan limits are in
[docs/deploy.md](docs/deploy.md).

### Without Docker

```bash
npm ci
npm test                       # no database or API key needed (PGlite in-process)
export API_KEYS=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))")
DATABASE_URL=postgres://rag:rag@localhost:5432/rag npm run dev   # needs PostgreSQL with pgvector
```

Configuration is read from environment variables (see [.env.example](.env.example)) and validated at
startup; an invalid value stops the server with a message that lists every problem. Migrations run
automatically when the server starts.

## HTTP API

| Method and path | What it does |
| --- | --- |
| `POST /documents` | Upload a PDF, DOCX or XLSX as `multipart/form-data` in the field `file`. `201` when indexed, `200` with `"duplicate": true` when the same file (same SHA-256) was already indexed. |
| `GET /documents` | List indexed documents, newest first. |
| `GET /documents/:id` / `DELETE /documents/:id` | Read or delete one document (its chunks go with it). |
| `POST /questions` | `{ "question": "...", "k": 5 }` (`k` optional, 1 to 20): a cited answer or a refusal. |
| `GET /health/ready` (alias `GET /health`) | Readiness: AI provider, reranker and database reachability; `503` while the database is down. |
| `GET /health/live` | Liveness: the process is serving. Does not check the database, so an outage does not get the container restarted. |
| `GET /metrics` | Prometheus metrics (see [Observability](#observability)). |

The health routes are public and `/metrics` needs only `METRICS_TOKEN` when one is set; every other route needs an API key (see
[Authentication](#authentication-and-rate-limits)).

Example with the fictitious compressor manual and the offline `fake` provider (real output, `id`
and timestamps will differ):

```bash
curl -H "Authorization: Bearer $API_KEYS" \
  -F file=@data/corpus/ventura-vx30-compressor.pdf http://localhost:3000/documents
curl -H "Authorization: Bearer $API_KEYS" -H 'content-type: application/json' \
  -d '{"question": "Quando trocar o óleo lubrificante?", "k": 3}' http://localhost:3000/questions
```

```json
{
  "status": "answered",
  "answer": "A cada 2.000 horas: troque o óleo lubrificante e o filtro de óleo.",
  "citations": [
    {
      "passage": "S2",
      "document": "ventura-vx30-compressor.pdf",
      "location": { "kind": "page", "page": 4 },
      "chunkIndex": 3,
      "excerpt": "4. Plano de manutenção preventiva Diariamente: drene o condensado do reservatório de ar e verifique o nível de óleo pelo visor com a máquina parada. A cada 500 horas: limpe o filtro de ar com ar comprimido de dentro para fora; troque o elemento se estiver danificado. A cada 2.000 horas: troque o ól…"
    }
  ]
}
```

A question the documents do not cover gets
`{"status": "refused", "answer": "The provided documents do not contain the answer to this question.", "citations": [], "reason": "not_in_documents"}`.

Errors always have the shape `{ "error": "<code>", "message": "..." }`: `missing_file` (400),
`invalid_request` (400), `missing_api_key` and `invalid_api_key` (401), `document_not_found` (404),
`file_too_large` (413, limit `MAX_UPLOAD_MB`), `unsupported_format` and `multipart_required` (415),
`corrupt_document` and `empty_document` (422), `rate_limited` (429), `ai_provider_error` (502) and
`ai_provider_unavailable` (503, after the provider's retries).

## Authentication and rate limits

[`src/http/auth.ts`](src/http/auth.ts) protects every route except `/health`:

- Clients send a key as `Authorization: Bearer <key>` or `X-API-Key: <key>`. Accepted keys come from
  `API_KEYS` (comma-separated, at least 24 characters each); the server refuses to start without it.
  Several keys allow rotation without downtime: add the new key, move the clients, remove the old one.
- The check runs in Fastify's `onRequest` hook, before the body is read, so a request without a valid
  key never reaches the parser, the database or the AI provider. It answers `401` with
  `WWW-Authenticate: Bearer`.
- Keys are compared as SHA-256 digests with `crypto.timingSafeEqual`, against every configured key,
  so response time does not leak how much of a guess was right. Logs only ever show a 12-character
  id derived from the digest, never the key.
- Each key gets `RATE_LIMIT_PER_MINUTE` requests per minute (default 60) through
  [`@fastify/rate-limit`](https://github.com/fastify/fastify-rate-limit). Past the limit the API answers
  `429 rate_limited` with `Retry-After`; every response carries `X-RateLimit-Limit` and
  `X-RateLimit-Remaining`. Requests rejected by the key check do not use up a key's budget.

Known limits: the counters live in the memory of one process, so with N replicas a key gets up to N
times its limit (a shared store such as Redis would fix that); a key cannot be scoped to read-only
use; and there is no per-IP limit on rejected keys, which relies on keys being long random strings
that cannot be guessed.

## Observability

- **Structured logs.** Fastify logs through [pino](https://getpino.io): one JSON object per line on
  stdout, level set by `LOG_LEVEL`. Every line written while handling a request carries `reqId`, and
  after authentication also `apiKeyId` (a 12-character id derived from the key, never the key).
  Uploads log the document id, format and chunk count; questions log the outcome and number of
  citations but **not the question text**, which may hold personal or confidential data.
- **Correlation id.** `reqId` is the caller's `X-Request-Id` when it is short and plain
  (`[A-Za-z0-9._:-]{1,64}`, so it cannot inject fake log lines), otherwise a new UUID. The API returns
  it in the `X-Request-Id` response header, including on `401` and `429`, so a client can quote it and
  the matching log lines are one search away
  ([`src/observability/request-id.ts`](src/observability/request-id.ts)).
- **Metrics.** `GET /metrics` serves the Prometheus text format from
  [`src/observability/metrics.ts`](src/observability/metrics.ts), using
  [prom-client](https://github.com/siimon/prom-client) with its own registry:

  | Metric | Type | Labels |
  | --- | --- | --- |
  | `http_request_duration_seconds` | histogram | `method`, `route` (the pattern, e.g. `/documents/:id`; `unmatched` for 404s), `status_code` |
  | `rag_ai_request_duration_seconds` | histogram | `provider`, `operation` (`embed_document`, `embed_query`, `draft_answer`), `outcome` (`success`, `error`) |
  | `rag_answers_total` | counter | `status` (`answered`, `refused`), `reason` (`none`, `no_passages`, `not_in_documents`, `ungrounded`) |
  | `rag_documents_uploaded_total` | counter | `format`, `result` (`created`, `duplicate`) |
  | `process_*`, `nodejs_*` | various | Node.js defaults: CPU, memory, event-loop lag, GC |

  Labels only take values from fixed sets or route patterns, so clients cannot create unbounded
  time series. AI latency is measured by wrapping the provider (`instrumentProvider`, a decorator), so
  neither provider knows about metrics. The refusal rate (`rag_answers_total` by `reason`) is the
  number to watch after changing the model, chunking or reranker.
- **Health.** Liveness and readiness are separate (table above), the usual split for orchestrators:
  restart a stuck process, but only stop routing traffic to one whose database is down.

`/metrics` takes no API key, so Prometheus can scrape it without access to documents. By default it
is open, for setups where only the internal network reaches the port (as in `docker-compose.yml`).
On a public URL set `METRICS_TOKEN`: `/metrics` then answers `401` unless the request carries
`Authorization: Bearer <METRICS_TOKEN>`, a separate secret that grants nothing else. No
OpenTelemetry tracing: the API is one process, and the correlation id plus the AI latency histogram
already show where a request spent its time.

## Storage: PostgreSQL + pgvector

`src/db/` and `src/documents/` keep everything in two tables (migration in
[`src/db/migrations.ts`](src/db/migrations.ts)):

- `documents`: file name, format, SHA-256, size, embedding model, chunk count. `UNIQUE (sha256,
  embedding_model)` makes uploads idempotent: a repeated file is detected before any parsing or AI
  call, and two concurrent uploads of it end with one row (the loser of the race gets the winner's).
- `chunks`: text, token count, source location (`jsonb`: page, sheet or body), the embedding and the
  model that produced it. `ON DELETE CASCADE` removes a document's chunks with it. A document and all
  its chunks are written in one transaction, so a failed upload leaves nothing behind.

The `embedding` column is a plain `vector` so that embeddings from different models (256-dim fake,
768-dim Gemini) can coexist. HNSW indexes need a fixed length, so on startup the server creates a
**partial expression index for the active model**, as the pgvector docs recommend:
`USING hnsw ((embedding::vector(N)) vector_cosine_ops) WHERE embedding_model = '<model>'`. Searches
use the same cast and filter, so the planner can use that index, and they never mix vectors from different models.
Switching `AI_PROVIDER` therefore means re-uploading documents for the new model.

Migrations run in one transaction under a PostgreSQL advisory lock, so two instances starting
together cannot apply the same migration twice.

Tests run the same SQL on [PGlite](https://pglite.dev) (PostgreSQL compiled to WebAssembly, with
pgvector) in-process, so `npm test` needs no database. CI additionally runs the store tests against a
real `pgvector/pgvector:pg17` service container, and checks that pgvector returns the same top results
as the in-memory reference index on the fictitious corpus.

## Vector search benchmark

[`scripts/bench-vector-search.ts`](scripts/bench-vector-search.ts) (`npm run bench:vector`) measures
what the HNSW index buys on the API's own search path. For each table size it builds the real schema
(`migrate` + `ensureVectorIndex`), inserts synthetic 768-dimensional embeddings through
`DocumentStore.insert` with the index already present, and runs the same queries through
`DocumentStore.search` in four modes: exact (index scans off, PostgreSQL compares every row) and HNSW
with `hnsw.ef_search` = 40 (pgvector's default), 100 and 200. It reports insert rows/s, client-side
p50/p95 latency, recall@20 of each HNSW setting against the exact result, and which plan PostgreSQL
chose. It fails if the exact mode touches the index, or if at the largest size the default setting
does not use it, because then the index would not be serving the API's query.

```bash
# needs a scratch PostgreSQL + pgvector database: its tables are dropped
BENCH_DATABASE_URL=postgres://rag:rag@localhost:5432/rag_bench npm run bench:vector
npm run bench:vector -- --sizes 10000,50000 --queries 200 --dims 768 --k 20 --ef-search 40,100,200
```

The `bench` job in CI runs it against a `pgvector/pgvector:pg17` service container with 10 000 and
50 000 rows and publishes the table in the job summary and as check-run annotations.

Result of the `bench` job on commit `54e177a` (PostgreSQL 17.12, pgvector 1.0.0, Node.js 22.24.0,
4 vCPU GitHub runner; 768 dimensions, 200 queries after 10 warm-up, k = 20):

| Rows | Mode | Plan | p50 (ms) | p95 (ms) | Recall@20 vs exact |
| --- | --- | --- | --- | --- | --- |
| 10 000 | exact (no index) | sequential scan | 44.40 | 45.33 | — |
| 10 000 | HNSW, ef_search = 40 | HNSW index | 1.07 | 1.22 | 100.0% |
| 10 000 | HNSW, ef_search = 100 | HNSW index | 1.69 | 1.98 | 100.0% |
| 10 000 | HNSW, ef_search = 200 | HNSW index | 2.57 | 2.90 | 100.0% |
| 50 000 | exact (no index) | sequential scan | 260.29 | 265.97 | — |
| 50 000 | HNSW, ef_search = 40 | HNSW index | 1.74 | 2.67 | 97.7% |
| 50 000 | HNSW, ef_search = 100 | HNSW index | 1.92 | 2.73 | 99.9% |
| 50 000 | HNSW, ef_search = 200 | HNSW index | 2.18 | 2.94 | 99.9% |

Inserts ran at 581 rows/s (10 000) and 611 rows/s (50 000) with the index present, one transaction
per 500-chunk document.

What was decided from it:

- **Keep the HNSW index.** Exact search grows with the table (44 ms at 10 000 rows, 260 ms at 50 000);
  the index stays around 2 ms.
- **`hnsw.ef_search` = 100 by default** (`VECTOR_EF_SEARCH`). At 50 000 rows pgvector's default of 40
  missed 2.3% of the true top 20; 100 missed 0.1% for 0.18 ms more at p50. 200 bought no extra recall.
  `DocumentStore.search` sets it with `set_config(..., true)` inside the search transaction, so it never
  leaks to other queries on the pooled connection.
- **ef_search is raised to k when k is larger.** An HNSW scan returns at most `ef_search` rows, so with
  the default of 40, `RERANK_CANDIDATES=100` would have returned about 40 candidates without an error.

Limits: the vectors are synthetic (200 clusters, fixed seed), so recall on real embeddings can be
lower; latency includes the client round trip on a shared CI runner, so compare modes within one run,
not across runs. The numbers above were measured before the store set `ef_search` itself; the job now
measures the store's own path, including that extra statement.

## How documents are ingested

`src/ingest/` turns an uploaded file into citable chunks:

| Format | Parser | Citation unit |
| --- | --- | --- |
| PDF | [`unpdf`](https://github.com/unjs/unpdf) (pdf.js) | page number |
| DOCX | [`mammoth`](https://github.com/mwilliamson/mammoth.js) | document body (DOCX has no fixed pages) |
| XLSX | [`read-excel-file`](https://gitlab.com/catamphetamine/read-excel-file) | sheet name; each row is rendered as `Header: value; ...` so it reads on its own |

- The format comes from the file extension and is checked against the file's magic bytes, so a
  renamed or truncated file is rejected with a clear error instead of a parser stack trace.
- A PDF without a text layer (a scan without OCR) is rejected as empty rather than indexed as nothing.
- The chunker splits on paragraphs, then sentences, and cuts inside a sentence only when a single
  sentence is longer than the limit. Chunks never cross a page or sheet boundary, so every chunk has
  an exact location. Consecutive chunks share a small overlap (default 600 tokens with 60 of
  overlap) so a fact on a boundary is still found in one piece.
- Token counts come from a simple deterministic tokenizer (runs of letters/digits plus punctuation).
  It is not any model's tokenizer; model tokenizers usually report more tokens for the same text.

## Retrieval eval

`npm run eval` ingests the fictitious equipment manuals in [`data/corpus/`](data/corpus/) (2 PDF,
2 DOCX, 2 XLSX, all invented) with the same parsers used for uploads, indexes them with a BM25
implementation in [`src/retrieval/bm25.ts`](src/retrieval/bm25.ts) and scores the 40 questions in
[`eval/perguntas.json`](eval/perguntas.json): answerable ones, trap questions with a false or unsafe
premise, and unanswerable ones the assistant must refuse. It runs offline with no API key, and CI
fails if the committed [`eval/resultados.md`](eval/resultados.md) does not match a fresh run.

Current numbers (BM25 only, from `eval/resultados.md`):

| Chunk size (tokens) | recall@3 | recall@5 | recall@8 | MRR@10 |
| --- | --- | --- | --- | --- |
| 300 | 81.3% | 96.9% | 100.0% | 0.782 |
| 600 | 84.4% | 96.9% | 100.0% | 0.795 |
| 1000 | 84.4% | 96.9% | 100.0% | 0.795 |

With the lexical reranker on top of 20 BM25 candidates (same file):

| Chunk size (tokens) | recall@3 without → with | MRR@10 without → with |
| --- | --- | --- |
| 300 | 81.3% → 87.5% | 0.782 → 0.802 |
| 600 | 84.4% → 87.5% | 0.795 → 0.789 |
| 1000 | 84.4% → 87.5% | 0.795 → 0.789 |

The corpus is small, so these numbers compare configurations on this corpus rather than predict
behavior at scale: one question is worth 3.1 points of recall, and the reranker's gain is one
question at 600 and 1000 tokens, with a slightly lower MRR. That is why reranking is off by default.

## Reranking

`src/retrieval/rerank.ts` defines a `Reranker` (reorders candidates, never adds one) and
`createRerankingRetriever()` (`src/answer/retrievers.ts`) turns any retriever into a two-stage one:
fetch `RERANK_CANDIDATES` chunks, rerank, keep the top k. Set `RERANKER=lexical` to use it in the API.

`LexicalReranker` is deterministic and makes no API calls. Its score is half the first-stage score
(normalized by the best candidate) and half two signals BM25 ignores, weighted by IDF over the
candidate list: how much of the question appears in a **single sentence** of the chunk (proximity),
and how much appears in the chunk at all, both matched on 5-letter prefixes so "trocar" meets
"troca". The weights were fixed before running the eval, not tuned on its 32 questions.

## LLM eval (answers, refusals, hallucinations)

`npm run eval:llm` needs `GEMINI_API_KEY`. It answers all 40 questions with Gemini over dense
retrieval (600-token chunks, k = 5), with and without the lexical reranker, and scores them
(`src/eval/answers.ts`):

- refusals are scored from the answer status alone: refusing an unanswerable question is correct,
  refusing a grounded one is a false refusal, and answering an unanswerable one is a hallucination;
- answered grounded questions go to an LLM judge (`src/eval/gemini-judge.ts`, temperature 0, JSON
  schema) that receives the question, the reference answer, the answer and the **full text** of the
  cited chunks, and returns `correct` (matches the reference; for a trap, also rejects the false
  premise) and `supported` (every claim is in the cited passages).

Results go to `eval/resultados-llm.md`. They are **pending**: no key has been configured yet, so the
file does not exist and no LLM number is published. CI does not run this eval (paid, non-deterministic
model); it runs the harness's unit tests with a scripted judge instead. Without a key the script
exits without writing anything.

## How answers are produced

`src/ai/` holds every AI call behind one interface, `AiProvider` (`embed` + `draftAnswer`), with two
implementations selected by `AI_PROVIDER`:

| Provider | Embeddings | Answers | Used for |
| --- | --- | --- | --- |
| `fake` | hashing trick over the BM25 analyzer's terms, 256 dims | extractive: the passage sentence covering most of the question's terms, or a refusal | tests, CI, local runs without a key |
| `gemini` | `gemini-embedding-001`, 768 dims, document/query task types | `gemini-2.5-flash` at temperature 0 with a JSON response schema | real use, with `GEMINI_API_KEY` |

The Gemini client calls the REST API with plain `fetch`: the key goes in the `x-goog-api-key`
header, each attempt has a timeout (`AI_TIMEOUT_MS`), and 408/429/5xx, timeouts and network errors are
retried with full-jitter exponential backoff, honoring `Retry-After`. Other 4xx errors fail at once.

`src/answer/answerQuestion()` is the retrieve, draft, verify step:

1. A `Retriever` returns the top-k chunks: pgvector in the API, BM25 or in-memory vectors in the
   eval and tests.
   With no hits it refuses without calling the model.
2. The chunks become passages `S1..Sk`, wrapped in `<passage>` tags. The system prompt says passages
   are data, not instructions, and the wrapper stops a document from closing its own tag.
3. The model's draft is checked: citations that do not name a passage it was given are dropped, and an
   answer left with no valid citation becomes a refusal (`reason: "ungrounded"`). Every returned
   answer therefore cites a document, its page or sheet, and the chunk position.

The fake provider proves the plumbing works offline; it says nothing about answer quality. A real
model's accuracy, refusals and hallucinations are measured by `npm run eval:llm` (see above).

## License

[MIT](LICENSE)
