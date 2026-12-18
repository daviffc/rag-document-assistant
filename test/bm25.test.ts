import { describe, expect, it } from 'vitest';
import { analyze, fold } from '../src/retrieval/analyzer.ts';
import { Bm25Index } from '../src/retrieval/bm25.ts';

describe('analyze', () => {
  it('folds case and accents and drops stopwords', () => {
    expect(analyze('Qual é a PRESSÃO máxima do compressor?')).toEqual(['pressao', 'maxima', 'compressor']);
    expect(fold('Manutenção')).toBe('manutencao');
  });

  it('splits model codes into searchable parts', () => {
    expect(analyze('VX-30 e GD-150')).toEqual(['vx', '30', 'gd', '150']);
  });
});

describe('Bm25Index', () => {
  const documents = [
    { id: 'oil', text: 'Troque o óleo do compressor a cada 2000 horas.' },
    { id: 'filter', text: 'Limpe o filtro de ar do compressor a cada 500 horas.' },
    { id: 'battery', text: 'Recarregue a bateria da empilhadeira quando chegar a 20%.' },
  ];
  const index = new Bm25Index(documents, (document) => document.text);

  it('ranks the document with the rarest matching terms first', () => {
    const hits = index.search('óleo do compressor', 3);
    expect(hits.map((hit) => hit.item.id)).toEqual(['oil', 'filter']);
    expect(hits.map((hit) => hit.rank)).toEqual([1, 2]);
    expect(hits[0]!.score).toBeGreaterThan(hits[1]!.score);
  });

  it('gives rare terms a higher IDF than common ones', () => {
    expect(index.idf('bateria')).toBeGreaterThan(index.idf('compressor'));
    expect(index.idf('inexistente')).toBeGreaterThan(index.idf('bateria'));
  });

  it('returns nothing for queries without known terms or with k = 0', () => {
    expect(index.search('gerador diesel', 5)).toEqual([]);
    expect(index.search('de a o', 5)).toEqual([]);
    expect(index.search('compressor', 0)).toEqual([]);
  });

  it('respects k and keeps insertion order on ties', () => {
    const tied = new Bm25Index(['alpha beta', 'alpha beta', 'alpha beta'], (text) => text);
    expect(tied.search('alpha', 2).map((hit) => hit.rank)).toEqual([1, 2]);
    expect(tied.search('alpha', 3).map((hit) => hit.score)).toEqual(Array(3).fill(tied.search('alpha', 1)[0]!.score));
  });

  it('penalizes long documents when b > 0', () => {
    const short = 'bomba centrífuga';
    const long = `bomba centrífuga ${'texto de preenchimento '.repeat(30)}`;
    const normalized = new Bm25Index([long, short], (text) => text, { k1: 1.2, b: 0.75 });
    expect(normalized.search('bomba', 2)[0]!.item).toBe(short);
    const unnormalized = new Bm25Index([long, short], (text) => text, { k1: 1.2, b: 0 });
    const [first, second] = unnormalized.search('bomba', 2);
    expect(first!.score).toBe(second!.score);
  });
});
