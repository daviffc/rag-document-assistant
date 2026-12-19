/** File formats the assistant can ingest. */
export type DocumentFormat = 'pdf' | 'docx' | 'xlsx';

/**
 * Where a piece of text came from inside its document. Every answer cites this, so it must be
 * precise enough for a person to open the file and find the passage.
 */
export type SourceLocation =
  | { kind: 'page'; page: number } // PDF, 1-based page number
  | { kind: 'sheet'; sheet: string } // XLSX, sheet (tab) name
  | { kind: 'body' }; // DOCX has no stable page numbers, only the document body

/** A contiguous region of a document that shares one source location. */
export interface DocumentSegment {
  location: SourceLocation;
  text: string;
}

export interface ParsedDocument {
  filename: string;
  format: DocumentFormat;
  segments: DocumentSegment[];
}

/** A retrievable unit of text. Chunks never cross segment boundaries, so their location is exact. */
export interface Chunk {
  /** Position of the chunk inside its document (0-based), used in citations. */
  index: number;
  text: string;
  tokenCount: number;
  location: SourceLocation;
}

/** A chunk together with the file it came from: the unit that retrieval returns and answers cite. */
export interface SourcedChunk extends Chunk {
  /** File name of the source document. */
  document: string;
}

export function describeLocation(location: SourceLocation): string {
  switch (location.kind) {
    case 'page':
      return `page ${location.page}`;
    case 'sheet':
      return `sheet "${location.sheet}"`;
    case 'body':
      return 'document body';
  }
}
