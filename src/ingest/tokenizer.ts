/**
 * Approximate tokenizer: one token per run of letters/digits and one per punctuation mark.
 *
 * It is not the tokenizer of any specific model. Real BPE tokenizers usually split long or
 * non-English words into several pieces, so they report more tokens than this for the same text.
 * It is deterministic, dependency-free and good enough to size chunks consistently, which is all
 * the chunker needs.
 */
const TOKEN_PATTERN = /[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu;

export function tokenize(text: string): string[] {
  return text.match(TOKEN_PATTERN) ?? [];
}

export function countTokens(text: string): number {
  return tokenize(text).length;
}
