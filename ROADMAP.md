# Roadmap

The MVP is built as self-contained modules. Each one lands on `main` with code, tests and
documentation, and only after CI is green.

- [x] 1. Scaffold: Node.js 22 + TypeScript + Fastify, validated config, ESLint, Vitest, CI, Dependabot
- [x] 2. Document ingestion: PDF (per page), DOCX and XLSX (per sheet) parsers with source locations, token-aware chunker with overlap
- [x] 3. Fictitious equipment-manual corpus, BM25 lexical retrieval and offline retrieval eval (`npm run eval`: recall@k and MRR across chunk sizes and k)
- [x] 4. AI providers behind one interface (deterministic fake + Gemini): embeddings, grounded answers with citations, refusal when the answer is not in the documents
- [x] 5. PostgreSQL + pgvector store and HTTP API: upload documents, ask questions, list documents
- [x] 6. Reranking and LLM-graded eval (answer accuracy, correct refusals, hallucinations; runs only with `GEMINI_API_KEY`)
- [ ] 7. Packaging: Dockerfile, docker-compose (API + Postgres/pgvector), one-command quickstart, final README with eval table
- [ ] 8. Study guide: `docs/SYSTEM-DESIGN.pt-BR.md`
