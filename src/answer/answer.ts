import type { AiProvider, Passage } from '../ai/types.ts';
import { describeLocation, type SourceLocation } from '../ingest/types.ts';
import type { Retriever, RetrievedChunk } from './retrievers.ts';

/** Fixed text for every refusal, so clients can rely on it and the model cannot word it badly. */
export const NOT_FOUND_MESSAGE = 'The provided documents do not contain the answer to this question.';

const EXCERPT_LENGTH = 300;

export interface Citation {
  /** Passage id the model cited ("S1", "S2", ...). */
  passage: string;
  document: string;
  location: SourceLocation;
  /** 0-based position of the chunk inside its document. */
  chunkIndex: number;
  excerpt: string;
}

export type RefusalReason =
  /** Retrieval found nothing to show the model, so the model was not called. */
  | 'no_passages'
  /** The model said the passages do not answer the question. */
  | 'not_in_documents'
  /** The model answered but cited no passage it was given, so the answer cannot be trusted. */
  | 'ungrounded';

export type AnswerResult =
  | { status: 'answered'; answer: string; citations: Citation[] }
  | { status: 'refused'; answer: string; citations: []; reason: RefusalReason };

export interface AnswerOptions {
  retriever: Retriever;
  provider: AiProvider;
  /** Passages shown to the model. Default 5. */
  k?: number;
}

/**
 * Retrieve, draft, verify. The model's draft is never returned as is: citations are filtered to
 * the passages actually sent, and an answer left with no valid citation is turned into a refusal.
 * That check is what lets the API promise "every answer cites its source".
 */
export async function answerQuestion(question: string, { retriever, provider, k = 5 }: AnswerOptions): Promise<AnswerResult> {
  const trimmed = question.trim();
  if (trimmed === '') throw new Error('question is empty');

  const retrieved = await retriever.search(trimmed, k);
  if (retrieved.length === 0) return refuse('no_passages');

  const passages = retrieved.map((hit, i) => toPassage(hit, `S${i + 1}`));
  const byId = new Map(passages.map((passage, i) => [passage.id, retrieved[i]!]));

  const draft = await provider.draftAnswer({ question: trimmed, passages });
  if (draft.status === 'refused') return refuse('not_in_documents');

  const citedIds = [...new Set(draft.citations.map((id) => id.trim().toUpperCase()))].filter((id) => byId.has(id));
  if (citedIds.length === 0 || draft.answer.trim() === '') return refuse('ungrounded');

  const citations = citedIds.map((id): Citation => {
    const { chunk } = byId.get(id)!;
    return {
      passage: id,
      document: chunk.document,
      location: chunk.location,
      chunkIndex: chunk.index,
      excerpt: excerpt(chunk.text),
    };
  });
  return { status: 'answered', answer: draft.answer.trim(), citations };
}

function toPassage({ chunk }: RetrievedChunk, id: string): Passage {
  return {
    id,
    source: `${chunk.document}, ${describeLocation(chunk.location)}, chunk ${chunk.index}`,
    text: chunk.text,
  };
}

function refuse(reason: RefusalReason): AnswerResult {
  return { status: 'refused', answer: NOT_FOUND_MESSAGE, citations: [], reason };
}

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= EXCERPT_LENGTH ? flat : `${flat.slice(0, EXCERPT_LENGTH - 1)}…`;
}
