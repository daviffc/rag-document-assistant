import { describe, expect, it } from 'vitest';
import { createBm25Retriever, createRerankingRetriever, type Retriever } from '../src/answer/retrievers.ts';
import type { SourcedChunk } from '../src/ingest/types.ts';
import { LexicalReranker, stem, type Reranker, type ScoredChunk } from '../src/retrieval/rerank.ts';

const chunk = (index: number, text: string): SourcedChunk => ({
  document: 'manual.pdf',
  index,
  tokenCount: text.split(/\s+/).length,
  location: { kind: 'page', page: index + 1 },
  text,
});

describe('stem', () => {
  it('maps word variants to the same prefix and leaves short terms alone', () => {
    expect(stem('trocar')).toBe(stem('trocado'));
    expect(stem('trocar')).toBe('troca');
    expect(stem('lubrificante')).toBe(stem('lubrificacao'));
    expect(stem('oleo')).toBe('oleo');
    expect(stem('bar')).toBe('bar');
  });
});

describe('LexicalReranker', () => {
  const reranker = new LexicalReranker();

  it('prefers the chunk whose sentence holds the question terms together', () => {
    const scattered = chunk(0, 'O filtro fica na lateral. Veja o capítulo de óleo. A troca exige ferramenta.');
    const together = chunk(1, 'Faça a troca do filtro de óleo a cada 2.000 horas.');
    // The first stage put the scattered chunk first with a slightly higher score.
    const ranked = reranker.rank('Quando trocar o filtro de óleo?', [
      { chunk: scattered, score: 1.1 },
      { chunk: together, score: 1.0 },
    ]);
    expect(ranked.map(({ chunk: c }) => c.index)).toEqual([1, 0]);
    expect(ranked[0]!.score).toBeGreaterThan(ranked[1]!.score);
  });

  it('keeps the first-stage order on ties and returns the input unchanged for an empty question', () => {
    const a = { chunk: chunk(0, 'alpha beta'), score: 1 };
    const b = { chunk: chunk(1, 'alpha beta'), score: 1 };
    expect(reranker.rank('alpha', [a, b]).map(({ chunk: c }) => c.index)).toEqual([0, 1]);
    expect(reranker.rank('de que o', [b, a])).toEqual([b, a]);
    expect(reranker.rank('alpha', [])).toEqual([]);
  });

  it('only reorders: never adds, drops or duplicates candidates', async () => {
    const candidates = [0, 1, 2, 3].map((i) => ({ chunk: chunk(i, `texto ${i} sobre bomba e vazão ${i * 10}`), score: 4 - i }));
    const ranked = await reranker.rerank('vazão da bomba', candidates);
    expect(ranked.map(({ chunk: c }) => c.index).sort()).toEqual([0, 1, 2, 3]);
  });

  it('rejects invalid weights', () => {
    expect(() => new LexicalReranker({ firstStage: 0, sentence: 0, coverage: 0 })).toThrow();
    expect(() => new LexicalReranker({ firstStage: -1, sentence: 1, coverage: 1 })).toThrow();
  });
});

describe('createRerankingRetriever', () => {
  it('asks the base retriever for the candidate count, reranks and cuts to k', async () => {
    const requested: number[] = [];
    const chunks = [chunk(0, 'a'), chunk(1, 'b'), chunk(2, 'c')];
    const base: Retriever = {
      async search(_question, k) {
        requested.push(k);
        return chunks.slice(0, k).map((c, i) => ({ chunk: c, score: 3 - i }));
      },
    };
    const reverse: Reranker = { name: 'reverse', rerank: async (_q, hits: readonly ScoredChunk[]) => [...hits].reverse() };
    const retriever = createRerankingRetriever(base, reverse, 3);

    expect((await retriever.search('q', 1)).map(({ chunk: c }) => c.index)).toEqual([2]);
    expect(requested).toEqual([3]);
    // k larger than the candidate count widens the first stage instead of truncating.
    await retriever.search('q', 5);
    expect(requested).toEqual([3, 5]);
    expect(await retriever.search('q', 0)).toEqual([]);
    expect(() => createRerankingRetriever(base, reverse, 0)).toThrow();
  });

  it('can bring a chunk from below k into the top k', async () => {
    const chunks = [
      chunk(0, 'Filtro de ar: limpar. Filtro de ar: inspecionar. Filtro de ar: verificar vedação.'),
      chunk(1, 'Capítulo de óleo e filtro.'),
      chunk(2, 'Faça a troca do filtro de óleo a cada 2.000 horas.'),
    ];
    const bm25 = createBm25Retriever(chunks);
    const reranked = createRerankingRetriever(bm25, new LexicalReranker(), 3);
    const question = 'Quando trocar o filtro de óleo?';
    const [plainTop] = await bm25.search(question, 1);
    const [rerankedTop] = await reranked.search(question, 1);
    expect(rerankedTop!.chunk.index).toBe(2);
    expect(plainTop!.chunk.index).not.toBe(2);
  });
});
