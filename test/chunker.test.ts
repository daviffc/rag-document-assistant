import { describe, expect, it } from 'vitest';
import { chunkSegments, chunkText } from '../src/ingest/chunker.ts';
import { countTokens } from '../src/ingest/tokenizer.ts';

const sentence = (n: number): string => `Sentence number ${n} describes step ${n} of the procedure.`;

describe('chunkText', () => {
  it('returns a single chunk when the text fits', () => {
    expect(chunkText('Short paragraph.\n\nAnother one.', { maxTokens: 50, overlapTokens: 5 })).toEqual([
      'Short paragraph.\nAnother one.',
    ]);
  });

  it('never exceeds maxTokens and keeps sentences whole', () => {
    const text = Array.from({ length: 40 }, (_, i) => sentence(i)).join(' ');
    const chunks = chunkText(text, { maxTokens: 40, overlapTokens: 0 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(countTokens(chunk)).toBeLessThanOrEqual(40);
      expect(chunk.endsWith('.')).toBe(true);
    }
    // Without overlap, the chunks rebuild the original sentence sequence.
    expect(chunks.join(' ').replace(/\n/g, ' ')).toBe(text);
  });

  it('repeats trailing sentences of a chunk at the start of the next when overlap is set', () => {
    const text = Array.from({ length: 12 }, (_, i) => sentence(i)).join(' ');
    const chunks = chunkText(text, { maxTokens: 40, overlapTokens: 12 });
    expect(chunks.length).toBeGreaterThan(1);
    for (let i = 1; i < chunks.length; i++) {
      const previousLast = chunks[i - 1]!.split('\n').at(-1)!;
      expect(chunks[i]!.startsWith(previousLast)).toBe(true);
    }
  });

  it('hard-splits a sentence that alone is larger than maxTokens', () => {
    const longSentence = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ');
    const chunks = chunkText(longSentence, { maxTokens: 30, overlapTokens: 0 });
    expect(chunks).toHaveLength(4);
    expect(chunks.every((chunk) => countTokens(chunk) <= 30)).toBe(true);
  });

  it('rejects overlap that is not smaller than the chunk size', () => {
    expect(() => chunkSegments([], { maxTokens: 10, overlapTokens: 10 })).toThrow(RangeError);
    expect(() => chunkSegments([], { maxTokens: 0, overlapTokens: 0 })).toThrow(RangeError);
  });
});

describe('chunkSegments', () => {
  it('numbers chunks across segments and keeps each chunk inside one location', () => {
    const chunks = chunkSegments(
      [
        { location: { kind: 'page', page: 1 }, text: Array.from({ length: 6 }, (_, i) => sentence(i)).join(' ') },
        { location: { kind: 'page', page: 2 }, text: sentence(99) },
      ],
      { maxTokens: 30, overlapTokens: 0 },
    );
    expect(chunks.map((chunk) => chunk.index)).toEqual(chunks.map((_, i) => i));
    expect(chunks.at(-1)).toMatchObject({ location: { kind: 'page', page: 2 }, text: sentence(99) });
    expect(chunks.filter((chunk) => chunk.location.kind === 'page' && chunk.location.page === 1).length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.tokenCount).toBe(countTokens(chunk.text));
  });
});
