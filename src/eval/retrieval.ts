import { chunkSegments, type ChunkOptions } from '../ingest/chunker.ts';
import type { ParsedDocument, SourcedChunk } from '../ingest/types.ts';
import { fold } from '../retrieval/analyzer.ts';
import { Bm25Index } from '../retrieval/bm25.ts';
import type { ScoredChunk } from '../retrieval/rerank.ts';
import { isGrounded, type GroundedQuestion, type Question } from './questions.ts';

export type CorpusChunk = SourcedChunk;

export interface RetrievalConfig {
  chunk: ChunkOptions;
  /** Cut-offs for recall@k. */
  ks: number[];
  /** MRR only looks at the first `mrrCutoff` results. */
  mrrCutoff: number;
  /**
   * Optional second stage: BM25 returns `candidates` chunks and `rank` reorders them before the
   * cut-offs are applied. Synchronous so the eval stays a plain function.
   */
  rerank?: {
    candidates: number;
    rank: (question: string, hits: readonly ScoredChunk[]) => ScoredChunk[];
  };
}

export interface QuestionResult {
  id: string;
  /** 1-based rank of the first relevant chunk, or null when none is in the top `mrrCutoff`. */
  firstRelevantRank: number | null;
}

export interface RetrievalReport {
  chunkCount: number;
  questionCount: number;
  recallAtK: Record<number, number>;
  mrr: number;
  perQuestion: QuestionResult[];
}

export function chunkCorpus(documents: ParsedDocument[], options: ChunkOptions): CorpusChunk[] {
  return documents.flatMap((document) =>
    chunkSegments(document.segments, options).map((chunk) => ({ ...chunk, document: document.filename })),
  );
}

/** Accent/case-insensitive and whitespace-insensitive, since PDF extraction re-wraps lines. */
export function normalizeForMatch(text: string): string {
  return fold(text).replace(/\s+/g, ' ').trim();
}

export function isRelevant(question: GroundedQuestion, chunk: CorpusChunk): boolean {
  return chunk.document === question.document && normalizeForMatch(chunk.text).includes(normalizeForMatch(question.evidence));
}

/**
 * Measures how well BM25 (optionally followed by a reranker) finds the chunk that holds each grounded question's evidence.
 * Fails loudly if some evidence string exists in no chunk at all, because then the question
 * (or the chunker) is broken and the numbers would be meaningless.
 */
export function evaluateRetrieval(
  documents: ParsedDocument[],
  questions: Question[],
  config: RetrievalConfig,
): RetrievalReport {
  const chunks = chunkCorpus(documents, config.chunk);
  const grounded = questions.filter(isGrounded);

  const unreachable = grounded.filter((question) => !chunks.some((chunk) => isRelevant(question, chunk)));
  if (unreachable.length > 0) {
    throw new Error(
      `evidence not found in any chunk (max ${config.chunk.maxTokens} tokens): ${unreachable.map((q) => q.id).join(', ')}`,
    );
  }

  const index = new Bm25Index(chunks, (chunk) => chunk.text);
  const depth = Math.max(config.mrrCutoff, ...config.ks);
  const ranked = (question: string): CorpusChunk[] => {
    if (config.rerank === undefined) return index.search(question, depth).map(({ item }) => item);
    const hits = index
      .search(question, Math.max(config.rerank.candidates, depth))
      .map(({ item, score }) => ({ chunk: item, score }));
    return config.rerank
      .rank(question, hits)
      .slice(0, depth)
      .map(({ chunk }) => chunk);
  };
  const perQuestion = grounded.map((question) => {
    const position = ranked(question.question).findIndex((chunk) => isRelevant(question, chunk));
    return { id: question.id, firstRelevantRank: position === -1 ? null : position + 1 };
  });

  const recallAtK: Record<number, number> = {};
  for (const k of config.ks) {
    recallAtK[k] = perQuestion.filter(({ firstRelevantRank: r }) => r !== null && r <= k).length / grounded.length;
  }
  const mrr =
    perQuestion.reduce(
      (sum, { firstRelevantRank: r }) => sum + (r !== null && r <= config.mrrCutoff ? 1 / r : 0),
      0,
    ) / grounded.length;

  return { chunkCount: chunks.length, questionCount: grounded.length, recallAtK, mrr, perQuestion };
}
