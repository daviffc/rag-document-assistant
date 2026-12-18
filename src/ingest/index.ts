import { chunkSegments, DEFAULT_CHUNK_OPTIONS, type ChunkOptions } from './chunker.ts';
import { parseDocument } from './parsers.ts';
import type { Chunk, ParsedDocument } from './types.ts';

export * from './chunker.ts';
export * from './errors.ts';
export * from './parsers.ts';
export * from './tokenizer.ts';
export * from './types.ts';

export interface IngestedDocument extends ParsedDocument {
  chunks: Chunk[];
}

/** Parses a file and splits it into citable chunks. Throws an IngestionError for bad input. */
export async function ingestDocument(
  filename: string,
  content: Buffer,
  options: ChunkOptions = DEFAULT_CHUNK_OPTIONS,
): Promise<IngestedDocument> {
  const parsed = await parseDocument(filename, content);
  return { ...parsed, chunks: chunkSegments(parsed.segments, options) };
}
