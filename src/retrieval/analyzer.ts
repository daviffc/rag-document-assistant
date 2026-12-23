/**
 * Text analysis for lexical search: lowercase, strip accents, split into letter/digit runs and drop
 * very common Portuguese and English words. The corpus and the questions are in Portuguese, but
 * documents uploaded by users may be in either language.
 *
 * No stemming: "lubrificante" and "lubrificação" are different terms. That keeps the analyzer
 * predictable; the eval shows what it costs.
 */
const STOPWORDS = new Set(
  [
    // Portuguese
    'a', 'ao', 'aos', 'as', 'com', 'como', 'da', 'das', 'de', 'do', 'dos', 'e', 'ela', 'ele', 'em',
    'entre', 'era', 'essa', 'esse', 'esta', 'este', 'eu', 'foi', 'ha', 'isso', 'isto', 'ja', 'mais',
    'mas', 'me', 'na', 'nas', 'no', 'nos', 'o', 'os', 'ou', 'para', 'pela', 'pelas', 'pelo', 'pelos',
    'por', 'qual', 'quais', 'quando', 'que', 'se', 'sem', 'ser', 'seu', 'sua', 'sao', 'tem', 'um',
    'uma', 'umas', 'uns', 'voce', 'deve', 'devo', 'posso', 'pode', 'preciso', 'quanto',
    'quantos', 'quantas', 'onde', 'cada', 'depois', 'antes', 'nao', 'sim',
    // English
    'an', 'and', 'are', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or',
    'the', 'to', 'what', 'when', 'which', 'with',
  ].map(fold),
);

const TERM_PATTERN = /[\p{L}\p{N}]+/gu;

/** Lowercases and removes diacritics, so "manutenção" and "manutencao" match. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function analyze(text: string): string[] {
  return (fold(text).match(TERM_PATTERN) ?? []).filter((term) => !STOPWORDS.has(term));
}

/** Splits on sentence punctuation and line breaks; spreadsheet rows are one line each. */
export function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}
