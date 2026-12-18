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

## License

[MIT](LICENSE)
