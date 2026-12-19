import { describe, expect, it } from 'vitest';
import { FakeAiProvider, splitSentences } from '../src/ai/fake.ts';
import { cosineSimilarity, dot, normalize } from '../src/ai/vector.ts';

describe('vector helpers', () => {
  it('normalizes to unit length and leaves zero vectors alone', () => {
    const unit = normalize([3, 4]);
    expect(unit[0]).toBeCloseTo(0.6);
    expect(unit[1]).toBeCloseTo(0.8);
    expect(normalize([0, 0])).toEqual([0, 0]);
  });

  it('computes cosine similarity and rejects mismatched lengths', () => {
    expect(cosineSimilarity([1, 0], [2, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 5])).toBeCloseTo(0);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(() => dot([1], [1, 2])).toThrow(/length mismatch/);
  });
});

describe('FakeAiProvider.embed', () => {
  const provider = new FakeAiProvider();

  it('returns deterministic unit vectors of the configured size', async () => {
    const [first] = await provider.embed(['Troque o óleo do compressor'], 'document');
    const [again] = await new FakeAiProvider().embed(['Troque o óleo do compressor'], 'query');
    expect(first).toHaveLength(256);
    expect(first).toEqual(again);
    expect(Math.sqrt(dot(first!, first!))).toBeCloseTo(1);
  });

  it('places texts that share terms closer than unrelated texts', async () => {
    const [query, related, unrelated] = await provider.embed(
      ['óleo do compressor', 'Troque o óleo do compressor a cada 2000 horas.', 'Recarregue a bateria da empilhadeira.'],
      'document',
    );
    expect(dot(query!, related!)).toBeGreaterThan(dot(query!, unrelated!));
  });

  it('embeds text with no indexable terms as a zero vector', async () => {
    const [empty] = await provider.embed(['?? e de'], 'query');
    expect(empty!.every((value) => value === 0)).toBe(true);
  });

  it('validates its options', () => {
    expect(() => new FakeAiProvider({ dimensions: 4 })).toThrow();
    expect(() => new FakeAiProvider({ answerThreshold: 0 })).toThrow();
    expect(new FakeAiProvider({ dimensions: 64 }).name).toBe('fake-hash-64');
  });
});

describe('FakeAiProvider.draftAnswer', () => {
  const provider = new FakeAiProvider();
  const passages = [
    { id: 'S1', source: 'a.pdf, page 1, chunk 0', text: 'Limpe o filtro de ar a cada 500 horas. Use ar comprimido seco.' },
    { id: 'S2', source: 'a.pdf, page 2, chunk 1', text: 'Troque o óleo do compressor a cada 2.000 horas.' },
  ];

  it('answers with the sentence that covers the question and cites its passage', async () => {
    const draft = await provider.draftAnswer({ question: 'Quando trocar o óleo do compressor?', passages });
    expect(draft).toEqual({
      status: 'answered',
      answer: 'Troque o óleo do compressor a cada 2.000 horas.',
      citations: ['S2'],
    });
  });

  it('refuses when no sentence covers enough of the question', async () => {
    const draft = await provider.draftAnswer({ question: 'Qual a garantia da empilhadeira elétrica?', passages });
    expect(draft).toEqual({ status: 'refused', answer: '', citations: [] });
  });

  it('refuses when there are no passages or no question terms', async () => {
    expect((await provider.draftAnswer({ question: 'óleo', passages: [] })).status).toBe('refused');
    expect((await provider.draftAnswer({ question: 'o que é?', passages })).status).toBe('refused');
  });

  it('splits sentences on punctuation and line breaks', () => {
    expect(splitSentences('Um. Dois!\nModelo: X; Pressão: 10 bar')).toEqual(['Um.', 'Dois!', 'Modelo: X;', 'Pressão: 10 bar']);
  });
});
