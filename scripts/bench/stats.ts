/**
 * Pure helpers for the vector search benchmark: a seeded random source, synthetic embeddings,
 * percentiles and recall. Kept apart from the script so they can be unit-tested.
 */

/** Mulberry32: a tiny seeded PRNG, so every run generates the same vectors. Returns [0, 1). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Standard normal sample (Box-Muller). */
export function gaussian(random: () => number): number {
  const u = 1 - random(); // (0, 1], so log(u) is finite
  const v = random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function unitVector(values: number[]): number[] {
  const norm = Math.sqrt(values.reduce((sum, x) => sum + x * x, 0));
  if (norm === 0) throw new Error('cannot normalize a zero vector');
  return values.map((x) => x / norm);
}

/**
 * Synthetic embeddings grouped around `clusters` random centers, like chunks of documents about a
 * few topics. Uniform random vectors would be the worst case for an approximate index and nothing
 * like real embeddings; clustered ones are closer, but still not real data.
 */
export class ClusteredVectors {
  private readonly random: () => number;
  private readonly centers: number[][];
  private readonly spread: number;

  constructor(options: { dimensions: number; clusters: number; spread: number; seed: number }) {
    this.random = seededRandom(options.seed);
    this.spread = options.spread;
    this.centers = Array.from({ length: options.clusters }, () =>
      unitVector(Array.from({ length: options.dimensions }, () => gaussian(this.random))),
    );
  }

  next(): number[] {
    const center = this.centers[Math.floor(this.random() * this.centers.length)]!;
    return unitVector(center.map((x) => x + gaussian(this.random) * this.spread / Math.sqrt(center.length)));
  }
}

/** Nearest-rank percentile (p in (0, 100]) of a non-empty list. */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) throw new Error('percentile of an empty list');
  if (!(p > 0 && p <= 100)) throw new Error('p must be in (0, 100]');
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1]!;
}

/** Share of the exact top-k that the approximate result also returned. An empty truth counts as 1. */
export function recall(exact: readonly string[], approximate: readonly string[]): number {
  if (exact.length === 0) return 1;
  const found = new Set(approximate);
  return exact.filter((id) => found.has(id)).length / exact.length;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) throw new Error('mean of an empty list');
  return values.reduce((sum, x) => sum + x, 0) / values.length;
}
