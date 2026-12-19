import type { AiProvider } from '../ai/types.ts';
import type { SourcedChunk } from '../ingest/types.ts';
import { Bm25Index } from '../retrieval/bm25.ts';
import { InMemoryVectorIndex } from '../retrieval/vector-index.ts';

export interface RetrievedChunk {
  chunk: SourcedChunk;
  /** Retriever-specific score: BM25 is unbounded, cosine is in [-1, 1]. Only the order matters. */
  score: number;
}

/** Anything that can turn a question into ranked chunks. The answer step does not care how. */
export interface Retriever {
  search(question: string, k: number): Promise<RetrievedChunk[]>;
}

/** Lexical retrieval: exact terms, no API calls. */
export function createBm25Retriever(chunks: readonly SourcedChunk[]): Retriever {
  const index = new Bm25Index(chunks, (chunk) => chunk.text);
  return {
    async search(question, k) {
      return index.search(question, k).map(({ item, score }) => ({ chunk: item, score }));
    },
  };
}

/**
 * Dense retrieval over an in-memory index: embeds every chunk once with `task = document`, then
 * each question with `task = query`.
 */
export async function createVectorRetriever(
  chunks: readonly SourcedChunk[],
  provider: AiProvider,
): Promise<Retriever> {
  const index = new InMemoryVectorIndex<SourcedChunk>(provider.embeddingDimensions);
  const vectors = await provider.embed(
    chunks.map((chunk) => chunk.text),
    'document',
  );
  chunks.forEach((chunk, i) => index.add(chunk, vectors[i]!));
  return {
    async search(question, k) {
      const [query] = await provider.embed([question], 'query');
      return index.search(query!, k).map(({ item, score }) => ({ chunk: item, score }));
    },
  };
}
