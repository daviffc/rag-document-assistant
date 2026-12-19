import { dot } from '../ai/vector.ts';
import type { SearchHit } from './bm25.ts';

/**
 * Brute-force nearest-neighbour search over unit-length vectors (dot product == cosine).
 *
 * It compares the query with every stored vector, which is fine for tests, the eval and a few
 * thousand chunks. The PostgreSQL + pgvector store replaces it for the API; this class stays as the
 * reference implementation those results can be checked against.
 */
export class InMemoryVectorIndex<T> {
  readonly dimensions: number;
  private readonly entries: { item: T; vector: number[] }[] = [];

  constructor(dimensions: number) {
    this.dimensions = dimensions;
  }

  get size(): number {
    return this.entries.length;
  }

  add(item: T, vector: number[]): void {
    if (vector.length !== this.dimensions) {
      throw new Error(`expected a vector of ${this.dimensions} dimensions, got ${vector.length}`);
    }
    this.entries.push({ item, vector });
  }

  /** Top-k items by similarity, highest first. Ties keep insertion order. */
  search(query: number[], k: number): SearchHit<T>[] {
    if (k <= 0) return [];
    return this.entries
      .map((entry, position) => ({ item: entry.item, score: dot(query, entry.vector), position }))
      .sort((left, right) => right.score - left.score || left.position - right.position)
      .slice(0, k)
      .map((entry, i) => ({ item: entry.item, score: entry.score, rank: i + 1 }));
  }
}
