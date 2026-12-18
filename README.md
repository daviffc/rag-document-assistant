# rag-document-assistant

> 🚧 **Work in progress.** See [ROADMAP.md](ROADMAP.md) for what is done and what is next.

An HTTP API that ingests PDF, DOCX and XLSX documents, indexes them in PostgreSQL + pgvector and
answers questions **citing where each answer came from** (document, page or sheet, chunk position).
When the answer is not in the documents, it says so instead of guessing.

Built with Node.js 22, TypeScript and Fastify. Every AI call goes through a provider interface: a
deterministic fake provider keeps tests and CI offline and free, and Gemini is used when
`GEMINI_API_KEY` is set.

## Run locally (current state)

```bash
npm ci
npm test
npm run dev          # http://localhost:3000/health
```

Configuration is read from environment variables (see [.env.example](.env.example)) and validated at
startup; an invalid value stops the server with a message that lists every problem.

## License

[MIT](LICENSE)
