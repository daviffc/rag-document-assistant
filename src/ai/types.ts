/**
 * Every AI call in the project goes through `AiProvider`. The rest of the code never talks to a
 * vendor SDK or HTTP API directly, so the deterministic fake provider can replace Gemini in tests
 * and CI, and another vendor can be added without touching retrieval or the HTTP layer.
 */

/**
 * Embedding models can encode a text differently depending on how it will be used. Gemini, for
 * example, has separate task types for indexed documents and for search queries.
 */
export type EmbeddingTask = 'document' | 'query';

/** A retrieved piece of text offered to the model as evidence. */
export interface Passage {
  /** Short id the model must cite, e.g. "S1". Only ids from the request are accepted back. */
  id: string;
  /** Human-readable origin, e.g. `manual.pdf, page 3, chunk 7`. Shown to the model for context. */
  source: string;
  text: string;
}

export interface AnswerRequest {
  question: string;
  passages: Passage[];
}

/**
 * What a provider returns before the answer is checked against the passages. `citations` holds
 * passage ids; anything the model invents is dropped later by `answerQuestion`.
 */
export interface AnswerDraft {
  status: 'answered' | 'refused';
  answer: string;
  citations: string[];
}

export interface AiProvider {
  /** Stable identifier, also stored next to embeddings so vectors from different models never mix. */
  readonly name: string;
  /** Length of every vector returned by `embed`. */
  readonly embeddingDimensions: number;
  /** Returns one unit-length vector per input text, in the same order. */
  embed(texts: readonly string[], task: EmbeddingTask): Promise<number[][]>;
  /** Drafts an answer that uses only the given passages, or refuses. */
  draftAnswer(request: AnswerRequest): Promise<AnswerDraft>;
}

/** Raised when a provider call fails after its retries, or returns something unusable. */
export class AiProviderError extends Error {
  readonly provider: string;
  /** HTTP status of the last attempt, when there was one. */
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(provider: string, message: string, options: { status?: number; retryable?: boolean; cause?: unknown } = {}) {
    super(`${provider}: ${message}`, { cause: options.cause });
    this.name = 'AiProviderError';
    this.provider = provider;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
  }
}
