import { countTokens, tokenize } from './tokenizer.ts';
import type { Chunk, DocumentSegment } from './types.ts';

export interface ChunkOptions {
  /** Upper bound for a chunk, in tokens (see tokenizer.ts). */
  maxTokens: number;
  /** Tokens from the end of a chunk repeated at the start of the next one, so a fact split across
   * the boundary is still retrievable from one chunk. Must be smaller than maxTokens. */
  overlapTokens: number;
}

export const DEFAULT_CHUNK_OPTIONS: ChunkOptions = { maxTokens: 600, overlapTokens: 60 };

interface Unit {
  text: string;
  tokens: number;
}

/**
 * Splits segments into chunks of at most `maxTokens`, preferring natural boundaries:
 * paragraphs first, then sentences, and only as a last resort a hard cut inside a sentence.
 * Chunk indexes are sequential across the whole document.
 */
export function chunkSegments(
  segments: DocumentSegment[],
  options: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): Chunk[] {
  validateOptions(options);
  const chunks: Chunk[] = [];
  for (const segment of segments) {
    for (const text of chunkText(segment.text, options)) {
      chunks.push({ index: chunks.length, text, tokenCount: countTokens(text), location: segment.location });
    }
  }
  return chunks;
}

/** Chunks a single block of text; exported for tests. */
export function chunkText(text: string, { maxTokens, overlapTokens }: ChunkOptions): string[] {
  const units = splitIntoUnits(text, maxTokens);
  const chunks: string[] = [];
  let current: Unit[] = [];
  let currentTokens = 0;
  // Units in `current` that were carried over from the previous chunk as overlap.
  let carried = 0;

  const flush = (): void => {
    if (current.length > carried) {
      chunks.push(current.map((unit) => unit.text).join('\n'));
    }
    // Keep the trailing units that fit in the overlap budget.
    const overlap: Unit[] = [];
    let overlapSize = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      const unit = current[i]!;
      if (overlapSize + unit.tokens > overlapTokens) break;
      overlap.unshift(unit);
      overlapSize += unit.tokens;
    }
    current = overlap;
    currentTokens = overlapSize;
    carried = overlap.length;
  };

  for (const unit of units) {
    if (currentTokens + unit.tokens > maxTokens && current.length > 0) {
      flush();
      // If the overlap plus the new unit still does not fit, drop the overlap.
      if (currentTokens + unit.tokens > maxTokens) {
        current = [];
        currentTokens = 0;
        carried = 0;
      }
    }
    current.push(unit);
    currentTokens += unit.tokens;
  }
  flush();
  return chunks;
}

/** Paragraphs, then sentences, then hard token windows; every unit fits in maxTokens. */
function splitIntoUnits(text: string, maxTokens: number): Unit[] {
  const units: Unit[] = [];
  const paragraphs = text
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/[ \t]+/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 0);

  for (const paragraph of paragraphs) {
    const tokens = countTokens(paragraph);
    if (tokens <= maxTokens) {
      units.push({ text: paragraph, tokens });
      continue;
    }
    for (const sentence of paragraph.split(/(?<=[.!?;:])\s+/)) {
      const sentenceTokens = countTokens(sentence);
      if (sentenceTokens <= maxTokens) {
        units.push({ text: sentence, tokens: sentenceTokens });
      } else {
        units.push(...hardSplit(sentence, maxTokens));
      }
    }
  }
  return units;
}

function hardSplit(sentence: string, maxTokens: number): Unit[] {
  const words = sentence.split(/\s+/).filter((word) => word.length > 0);
  const units: Unit[] = [];
  let buffer: string[] = [];
  let bufferTokens = 0;
  for (const word of words) {
    const wordTokens = tokenize(word).length;
    if (bufferTokens + wordTokens > maxTokens && buffer.length > 0) {
      units.push({ text: buffer.join(' '), tokens: bufferTokens });
      buffer = [];
      bufferTokens = 0;
    }
    buffer.push(word);
    bufferTokens += wordTokens;
  }
  if (buffer.length > 0) units.push({ text: buffer.join(' '), tokens: bufferTokens });
  return units;
}

function validateOptions({ maxTokens, overlapTokens }: ChunkOptions): void {
  if (!Number.isInteger(maxTokens) || maxTokens < 1) {
    throw new RangeError(`maxTokens must be a positive integer, got ${maxTokens}`);
  }
  if (!Number.isInteger(overlapTokens) || overlapTokens < 0 || overlapTokens >= maxTokens) {
    throw new RangeError(`overlapTokens must be an integer in [0, maxTokens), got ${overlapTokens}`);
  }
}
