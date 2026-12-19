/** Small vector helpers shared by the providers and the in-memory vector index. */

/** Scales a vector to length 1. A zero vector is returned unchanged (it matches nothing). */
export function normalize(vector: readonly number[]): number[] {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) return [...vector];
  return vector.map((value) => value / norm);
}

export function dot(left: readonly number[], right: readonly number[]): number {
  if (left.length !== right.length) {
    throw new Error(`vector length mismatch: ${left.length} vs ${right.length}`);
  }
  let sum = 0;
  for (let i = 0; i < left.length; i++) sum += left[i]! * right[i]!;
  return sum;
}

/** Cosine similarity; equals the dot product when both vectors are already normalized. */
export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  const denominator = Math.sqrt(dot(left, left)) * Math.sqrt(dot(right, right));
  return denominator === 0 ? 0 : dot(left, right) / denominator;
}
