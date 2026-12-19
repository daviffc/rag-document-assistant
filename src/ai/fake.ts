import { analyze } from '../retrieval/analyzer.ts';
import type { AiProvider, AnswerDraft, AnswerRequest, EmbeddingTask } from './types.ts';
import { normalize } from './vector.ts';

export interface FakeProviderOptions {
  /** Vector length. Default 256. */
  dimensions?: number;
  /**
   * Fraction of the question's terms that one passage sentence must contain for the fake model
   * to answer with it. Below this it refuses. Default 0.5.
   */
  answerThreshold?: number;
}

/**
 * Deterministic, offline stand-in for an LLM. It exists so tests and CI exercise the whole
 * pipeline (embed, retrieve, answer, cite, refuse) with no API key, no network and no cost.
 *
 * - Embeddings use the hashing trick: each analyzed term is hashed to one of `dimensions` buckets
 *   with a +1/-1 sign, then the vector is normalized. Texts that share terms get similar vectors.
 *   There is no semantics: synonyms do not match.
 * - Answers are extractive: the sentence that covers the largest share of the question's terms is
 *   returned verbatim, citing its passage. If no sentence covers enough terms, it refuses.
 *
 * Its quality numbers say nothing about a real model; it only proves the plumbing works.
 */
export class FakeAiProvider implements AiProvider {
  readonly name: string;
  readonly embeddingDimensions: number;
  private readonly answerThreshold: number;

  constructor(options: FakeProviderOptions = {}) {
    this.embeddingDimensions = options.dimensions ?? 256;
    this.answerThreshold = options.answerThreshold ?? 0.5;
    if (!Number.isInteger(this.embeddingDimensions) || this.embeddingDimensions < 8) {
      throw new Error('dimensions must be an integer >= 8');
    }
    if (this.answerThreshold <= 0 || this.answerThreshold > 1) {
      throw new Error('answerThreshold must be in (0, 1]');
    }
    this.name = `fake-hash-${this.embeddingDimensions}`;
  }

  async embed(texts: readonly string[], _task: EmbeddingTask): Promise<number[][]> {
    return texts.map((text) => this.embedOne(text));
  }

  async draftAnswer({ question, passages }: AnswerRequest): Promise<AnswerDraft> {
    const questionTerms = new Set(analyze(question));
    let best: { passageId: string; sentence: string; coverage: number } | undefined;

    if (questionTerms.size > 0) {
      for (const passage of passages) {
        for (const sentence of splitSentences(passage.text)) {
          const sentenceTerms = new Set(analyze(sentence));
          let shared = 0;
          for (const term of questionTerms) if (sentenceTerms.has(term)) shared++;
          const coverage = shared / questionTerms.size;
          // Strictly greater: on ties the earlier (better-ranked) passage wins.
          if (best === undefined || coverage > best.coverage) {
            best = { passageId: passage.id, sentence, coverage };
          }
        }
      }
    }

    if (best === undefined || best.coverage < this.answerThreshold) {
      return { status: 'refused', answer: '', citations: [] };
    }
    return { status: 'answered', answer: best.sentence, citations: [best.passageId] };
  }

  private embedOne(text: string): number[] {
    const vector = new Array<number>(this.embeddingDimensions).fill(0);
    for (const term of analyze(text)) {
      const hash = fnv1a(term);
      const bucket = hash % this.embeddingDimensions;
      // A second, independent bit picks the sign, so collisions cancel out on average.
      const sign = (hash >>> 31) === 0 ? 1 : -1;
      vector[bucket]! += sign;
    }
    return normalize(vector);
  }
}

/** 32-bit FNV-1a: tiny, fast and stable across platforms and Node versions. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Splits on sentence punctuation and line breaks; spreadsheet rows are one line each. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}
