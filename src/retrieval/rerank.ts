import type { SourcedChunk } from '../ingest/types.ts';
import { analyze, splitSentences } from './analyzer.ts';

/** A chunk with the score the first-stage retriever gave it. */
export interface ScoredChunk {
  chunk: SourcedChunk;
  score: number;
}

/**
 * Second stage of retrieval: takes the candidates a fast first-stage retriever returned and puts
 * them in a better order. It only reorders; it never adds a chunk the first stage did not find.
 */
export interface Reranker {
  readonly name: string;
  rerank(question: string, candidates: readonly ScoredChunk[]): Promise<ScoredChunk[]>;
}

export interface LexicalRerankerWeights {
  /** First-stage score, divided by the best candidate's score so it lands in [0, 1]. */
  firstStage: number;
  /** Share of the question's (IDF-weighted) terms found in the best single sentence of the chunk. */
  sentence: number;
  /** Share of the question's (IDF-weighted) terms found anywhere in the chunk. */
  coverage: number;
}

/**
 * Fixed before the eval was run, not tuned on it: tuning weights on 32 questions would only
 * memorize those questions.
 */
export const DEFAULT_LEXICAL_WEIGHTS: LexicalRerankerWeights = { firstStage: 0.5, sentence: 0.3, coverage: 0.2 };

const STEM_LENGTH = 5;

/**
 * Crude prefix stemmer: keeps the first 5 letters of a term. It makes "troca", "trocar" and
 * "trocado" all "troca", and "lubrificante" and "lubrificacao" both "lubri". It misses spelling
 * changes ("troque" stays "troqu") and over-merges some words ("compressor" and "compressao"), and
 * it is used only inside the reranker, where a false match can reorder candidates but never add one.
 */
export function stem(term: string): string {
  return term.length <= STEM_LENGTH ? term : term.slice(0, STEM_LENGTH);
}

function stems(text: string): Set<string> {
  return new Set(analyze(text).map(stem));
}

/**
 * Deterministic reranker that needs no model and no network. BM25 scores a chunk as a bag of words;
 * this adds two signals BM25 ignores:
 *
 * - proximity: a chunk whose question terms sit together in one sentence is more likely to hold the
 *   answer than one that mentions them in different paragraphs;
 * - word variants: matching on stems lets "trocar" in the question meet "troca" in the manual.
 *
 * Term weights are IDF computed over the candidate list, so a term every candidate shares (the
 * equipment name, usually) counts little and the distinctive term decides.
 */
export class LexicalReranker implements Reranker {
  readonly name = 'lexical';
  private readonly weights: LexicalRerankerWeights;

  constructor(weights: LexicalRerankerWeights = DEFAULT_LEXICAL_WEIGHTS) {
    const values = Object.values(weights);
    if (values.some((value) => !Number.isFinite(value) || value < 0) || values.every((value) => value === 0)) {
      throw new Error('reranker weights must be non-negative and not all zero');
    }
    this.weights = weights;
  }

  async rerank(question: string, candidates: readonly ScoredChunk[]): Promise<ScoredChunk[]> {
    return this.rank(question, candidates);
  }

  /** Synchronous core, used by the offline eval. */
  rank(question: string, candidates: readonly ScoredChunk[]): ScoredChunk[] {
    const queryStems = [...stems(question)];
    if (queryStems.length === 0 || candidates.length === 0) return [...candidates];

    const chunkStems = candidates.map(({ chunk }) => stems(chunk.text));
    const n = candidates.length;
    const weightOf = new Map<string, number>();
    for (const term of queryStems) {
      const df = chunkStems.filter((set) => set.has(term)).length;
      weightOf.set(term, Math.log(1 + (n - df + 0.5) / (df + 0.5)));
    }
    const totalWeight = queryStems.reduce((sum, term) => sum + weightOf.get(term)!, 0);
    const share = (set: Set<string>): number =>
      totalWeight === 0 ? 0 : queryStems.reduce((sum, term) => sum + (set.has(term) ? weightOf.get(term)! : 0), 0) / totalWeight;

    const bestFirstStage = Math.max(...candidates.map(({ score }) => score));
    const { firstStage, sentence, coverage } = this.weights;
    const weightSum = firstStage + sentence + coverage;

    return candidates
      .map((candidate, position) => {
        const firstStageScore = bestFirstStage > 0 ? Math.max(0, candidate.score) / bestFirstStage : 0;
        const sentenceScore = Math.max(0, ...splitSentences(candidate.chunk.text).map((text) => share(stems(text))));
        const coverageScore = share(chunkStems[position]!);
        const score = (firstStage * firstStageScore + sentence * sentenceScore + coverage * coverageScore) / weightSum;
        return { chunk: candidate.chunk, score, position };
      })
      .sort((left, right) => right.score - left.score || left.position - right.position)
      .map(({ chunk, score }) => ({ chunk, score }));
  }
}
