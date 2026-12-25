# Roadmap

The MVP is built as self-contained modules. Each one lands on `main` with code, tests and
documentation, and only after CI is green.

- [x] 1. Scaffold: Node.js 22 + TypeScript + Fastify, validated config, ESLint, Vitest, CI, Dependabot
- [x] 2. Document ingestion: PDF (per page), DOCX and XLSX (per sheet) parsers with source locations, token-aware chunker with overlap
- [x] 3. Fictitious equipment-manual corpus, BM25 lexical retrieval and offline retrieval eval (`npm run eval`: recall@k and MRR across chunk sizes and k)
- [x] 4. AI providers behind one interface (deterministic fake + Gemini): embeddings, grounded answers with citations, refusal when the answer is not in the documents
- [x] 5. PostgreSQL + pgvector store and HTTP API: upload documents, ask questions, list documents
- [x] 6. Reranking and LLM-graded eval (answer accuracy, correct refusals, hallucinations; runs only with `GEMINI_API_KEY`)
- [x] 7. Security: API-key authentication (Bearer or `X-API-Key`, several keys for rotation) and per-key rate limiting, with access-denied tests
- [x] 8. Observability: structured logs with a correlation id, Prometheus metrics, readiness vs. liveness checks
- [x] 9. Packaging: Dockerfile, docker-compose (API + Postgres/pgvector), one-command quickstart, image smoke test in CI, final README with eval table (the LLM-graded table stays pending until a `GEMINI_API_KEY` is available)
- [x] 10. Demo deployment: Render Blueprint (`render.yaml`), `docs/deploy.md`, optional `METRICS_TOKEN` so `/metrics` can sit behind a public URL
- [x] 11. Performance: vector search benchmark (`npm run bench:vector`, `bench` CI job against real PostgreSQL + pgvector), CI numbers in the README, and the decision taken from them: `hnsw.ef_search` = 100 by default (`VECTOR_EF_SEARCH`), raised to k when k is larger
- [x] 12. Technical summary in Portuguese: `docs/SYSTEM-DESIGN.pt-BR.md`

Not applicable: OpenTelemetry tracing. The API is a single process whose only outbound calls are
PostgreSQL and the AI provider; the correlation id in logs plus the per-call AI latency histogram
answer "where did this request spend its time" without a tracing backend to run.
