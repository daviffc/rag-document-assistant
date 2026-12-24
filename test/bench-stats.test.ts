import { describe, expect, it } from 'vitest';
import { ClusteredVectors, mean, percentile, recall, seededRandom } from '../scripts/bench/stats.ts';
import { cosineSimilarity } from '../src/ai/vector.ts';

describe('benchmark helpers', () => {
  it('generates the same sequence for the same seed', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(first.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(seededRandom(43)()).not.toBe(first[0]);
  });

  it('makes unit vectors that are closer within a cluster than across clusters', () => {
    const one = new ClusteredVectors({ dimensions: 64, clusters: 1, spread: 0.5, seed: 1 });
    const a = one.next();
    const b = one.next();
    expect(Math.hypot(...a)).toBeCloseTo(1, 10);
    const other = new ClusteredVectors({ dimensions: 64, clusters: 1, spread: 0.5, seed: 2 }).next();
    expect(cosineSimilarity(a, b)).toBeGreaterThan(cosineSimilarity(a, other));
  });

  it('computes nearest-rank percentiles', () => {
    const values = [5, 1, 4, 2, 3, 6, 7, 8, 9, 10];
    expect(percentile(values, 50)).toBe(5);
    expect(percentile(values, 95)).toBe(10);
    expect(percentile(values, 100)).toBe(10);
    expect(percentile([7], 50)).toBe(7);
    expect(() => percentile([], 50)).toThrow();
    expect(() => percentile(values, 0)).toThrow();
  });

  it('measures recall against the exact result', () => {
    expect(recall(['a', 'b', 'c', 'd'], ['a', 'c', 'x', 'y'])).toBe(0.5);
    expect(recall(['a'], ['a'])).toBe(1);
    expect(recall([], ['a'])).toBe(1);
    expect(mean([1, 2, 3])).toBe(2);
  });
});
