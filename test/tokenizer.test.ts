import { describe, expect, it } from 'vitest';
import { countTokens, tokenize } from '../src/ingest/tokenizer.ts';

describe('tokenize', () => {
  it('splits words, numbers and punctuation', () => {
    expect(tokenize('Fault E01: overheating (above 110 °C).')).toEqual([
      'Fault', 'E01', ':', 'overheating', '(', 'above', '110', '°', 'C', ')', '.',
    ]);
  });

  it('keeps accented letters inside words', () => {
    expect(tokenize('manutenção preventiva')).toEqual(['manutenção', 'preventiva']);
  });

  it('returns zero for blank text', () => {
    expect(countTokens('  \n\t ')).toBe(0);
  });
});
