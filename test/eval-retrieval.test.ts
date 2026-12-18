import { describe, expect, it } from 'vitest';
import { parseQuestions } from '../src/eval/questions.ts';
import { evaluateRetrieval, normalizeForMatch } from '../src/eval/retrieval.ts';
import type { ParsedDocument } from '../src/ingest/types.ts';

const documents: ParsedDocument[] = [
  {
    filename: 'compressor.pdf',
    format: 'pdf',
    segments: [
      { location: { kind: 'page', page: 1 }, text: 'Pressão máxima de trabalho: 10 bar.' },
      { location: { kind: 'page', page: 2 }, text: 'Troque o óleo a cada 2.000 horas.' },
    ],
  },
  {
    filename: 'bomba.docx',
    format: 'docx',
    segments: [{ location: { kind: 'body' }, text: 'A bomba não pode funcionar a seco.' }],
  },
];

const config = { chunk: { maxTokens: 50, overlapTokens: 5 }, ks: [1, 3], mrrCutoff: 10 };

describe('evaluateRetrieval', () => {
  it('computes recall@k and MRR over grounded questions only', () => {
    const questions = parseQuestions([
      { id: 'a', type: 'answerable', question: 'pressão máxima', document: 'compressor.pdf', evidence: 'Pressão máxima de trabalho', expectedAnswer: '10 bar' },
      // "bar" also matches page 1 only, but the evidence is on page 2: rank must not be 1.
      { id: 'b', type: 'answerable', question: 'quantas horas para o óleo', document: 'compressor.pdf', evidence: 'troque o oleo', expectedAnswer: '2000 h' },
      { id: 'c', type: 'trap', question: 'ligar a bomba a seco', document: 'bomba.docx', evidence: 'funcionar a seco', expectedAnswer: 'não' },
      { id: 'd', type: 'unanswerable', question: 'preço do compressor', expectedAnswer: 'recusar' },
    ]);
    const report = evaluateRetrieval(documents, questions, config);
    expect(report.questionCount).toBe(3);
    expect(report.chunkCount).toBe(3);
    expect(report.perQuestion.map((result) => result.id)).toEqual(['a', 'b', 'c']);
    expect(report.perQuestion.every((result) => result.firstRelevantRank === 1)).toBe(true);
    expect(report.recallAtK).toEqual({ 1: 1, 3: 1 });
    expect(report.mrr).toBe(1);
  });

  it('counts a question whose evidence is never retrieved as a miss', () => {
    const questions = parseQuestions([
      { id: 'x', type: 'answerable', question: 'consumo de energia elétrica', document: 'compressor.pdf', evidence: '10 bar', expectedAnswer: '?' },
    ]);
    const report = evaluateRetrieval(documents, questions, config);
    expect(report.perQuestion[0]!.firstRelevantRank).toBeNull();
    expect(report.recallAtK[3]).toBe(0);
    expect(report.mrr).toBe(0);
  });

  it('rejects questions whose evidence is in no chunk', () => {
    const questions = parseQuestions([
      { id: 'broken', type: 'answerable', question: 'garantia', document: 'compressor.pdf', evidence: 'garantia de 24 meses', expectedAnswer: '?' },
    ]);
    expect(() => evaluateRetrieval(documents, questions, config)).toThrow(/broken/);
  });
});

describe('parseQuestions', () => {
  it('rejects duplicate ids and grounded questions without evidence', () => {
    const base = { id: 'q', type: 'unanswerable', question: 'x', expectedAnswer: 'y' };
    expect(() => parseQuestions([base, base])).toThrow(/duplicate/);
    expect(() => parseQuestions([{ ...base, type: 'answerable', document: 'a.pdf' }])).toThrow();
  });
});

describe('normalizeForMatch', () => {
  it('ignores accents, case and line wrapping', () => {
    expect(normalizeForMatch('Pressão  MÁXIMA\nde trabalho')).toBe('pressao maxima de trabalho');
  });
});
