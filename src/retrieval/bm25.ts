import { analyze } from './analyzer.ts';

export interface Bm25Options {
  /** Term-frequency saturation. Higher values let repeated terms keep adding score. */
  k1: number;
  /** Length normalization: 0 ignores document length, 1 fully normalizes by it. */
  b: number;
}

export const DEFAULT_BM25_OPTIONS: Bm25Options = { k1: 1.2, b: 0.75 };

export interface SearchHit<T> {
  item: T;
  score: number;
  /** 1-based position in the result list. */
  rank: number;
}

interface IndexedDocument<T> {
  item: T;
  termFrequencies: Map<string, number>;
  length: number;
}

/**
 * In-memory Okapi BM25 index. It is the offline baseline for retrieval: it needs no API key and is
 * fully deterministic, so the retrieval eval can run in CI on every push.
 *
 * score(q, d) = sum over query terms t of IDF(t) * tf(t,d) * (k1 + 1) / (tf(t,d) + k1 * (1 - b + b * |d| / avgdl))
 * IDF(t) = ln(1 + (N - df(t) + 0.5) / (df(t) + 0.5))   (always positive)
 */
export class Bm25Index<T> {
  private readonly documents: IndexedDocument<T>[];
  private readonly documentFrequency = new Map<string, number>();
  private readonly averageLength: number;
  private readonly options: Bm25Options;

  constructor(items: readonly T[], getText: (item: T) => string, options: Bm25Options = DEFAULT_BM25_OPTIONS) {
    this.options = options;
    this.documents = items.map((item) => {
      const terms = analyze(getText(item));
      const termFrequencies = new Map<string, number>();
      for (const term of terms) termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + 1);
      for (const term of termFrequencies.keys()) {
        this.documentFrequency.set(term, (this.documentFrequency.get(term) ?? 0) + 1);
      }
      return { item, termFrequencies, length: terms.length };
    });
    const totalLength = this.documents.reduce((sum, document) => sum + document.length, 0);
    this.averageLength = this.documents.length === 0 ? 0 : totalLength / this.documents.length;
  }

  get size(): number {
    return this.documents.length;
  }

  idf(term: string): number {
    const df = this.documentFrequency.get(term) ?? 0;
    const n = this.documents.length;
    return Math.log(1 + (n - df + 0.5) / (df + 0.5));
  }

  /** Top-k documents with a positive score. Ties keep insertion order, so results are stable. */
  search(query: string, k: number): SearchHit<T>[] {
    const queryTerms = [...new Set(analyze(query))];
    if (queryTerms.length === 0 || k <= 0) return [];
    const { k1, b } = this.options;

    const scored = this.documents.map((document, position) => {
      let score = 0;
      for (const term of queryTerms) {
        const tf = document.termFrequencies.get(term);
        if (tf === undefined) continue;
        const lengthRatio = this.averageLength === 0 ? 0 : document.length / this.averageLength;
        score += (this.idf(term) * tf * (k1 + 1)) / (tf + k1 * (1 - b + b * lengthRatio));
      }
      return { item: document.item, score, position };
    });

    return scored
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score || left.position - right.position)
      .slice(0, k)
      .map((entry, i) => ({ item: entry.item, score: entry.score, rank: i + 1 }));
  }
}
