import { createHash } from 'node:crypto';
import type { Retriever } from '../answer/retrievers.ts';
import type { AiProvider } from '../ai/types.ts';
import type { SqlClient } from '../db/client.ts';
import { ensureVectorIndex, migrate } from '../db/migrations.ts';
import { ingestDocument } from '../ingest/index.ts';
import type { ChunkOptions } from '../ingest/chunker.ts';
import { DocumentStore, type DocumentSummary } from './store.ts';

/** Applies migrations and makes sure the active embedding model has its HNSW index. */
export async function prepareDatabase(db: SqlClient, provider: AiProvider): Promise<void> {
  await migrate(db);
  await ensureVectorIndex(db, provider.name, provider.embeddingDimensions);
}

export interface AddDocumentResult {
  document: DocumentSummary;
  /** False when the same file was already indexed with the same embedding model. */
  created: boolean;
}

/**
 * Upload flow: hash, skip if already indexed, parse and chunk, embed every chunk, store everything
 * in one transaction. The hash check runs before parsing so a repeated upload costs no AI calls.
 */
export async function addDocument(
  store: DocumentStore,
  provider: AiProvider,
  filename: string,
  content: Buffer,
  chunkOptions?: ChunkOptions,
): Promise<AddDocumentResult> {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const existing = await store.findByHash(sha256, provider.name);
  if (existing !== undefined) return { document: existing, created: false };

  const ingested = await ingestDocument(filename, content, chunkOptions);
  const vectors = await provider.embed(
    ingested.chunks.map((chunk) => chunk.text),
    'document',
  );
  return store.insert({
    filename: ingested.filename,
    format: ingested.format,
    sha256,
    sizeBytes: content.length,
    embeddingModel: provider.name,
    chunks: ingested.chunks,
    vectors,
  });
}

/** Dense retrieval backed by pgvector: the question is embedded with `task = query`. */
export function createPgVectorRetriever(store: DocumentStore, provider: AiProvider): Retriever {
  return {
    async search(question, k) {
      const [query] = await provider.embed([question], 'query');
      return store.search(query!, provider.name, k);
    },
  };
}
