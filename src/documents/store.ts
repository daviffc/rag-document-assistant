import type { RetrievedChunk } from '../answer/retrievers.ts';
import { isUniqueViolation, type SqlClient, type SqlExecutor } from '../db/client.ts';
import type { Chunk, DocumentFormat, SourceLocation } from '../ingest/types.ts';

/** A stored document as the API returns it (chunks and vectors stay in the database). */
export interface DocumentSummary {
  id: string;
  filename: string;
  format: DocumentFormat;
  sha256: string;
  sizeBytes: number;
  embeddingModel: string;
  chunkCount: number;
  createdAt: string;
}

export interface NewDocument {
  filename: string;
  format: DocumentFormat;
  sha256: string;
  sizeBytes: number;
  embeddingModel: string;
  chunks: readonly Chunk[];
  /** One vector per chunk, same order. */
  vectors: readonly (readonly number[])[];
}

interface DocumentRow {
  id: string;
  filename: string;
  format: DocumentFormat;
  sha256: string;
  size_bytes: number;
  embedding_model: string;
  chunk_count: number;
  created_at: Date | string;
}

interface ChunkRow {
  filename: string;
  chunk_index: number;
  text: string;
  token_count: number;
  location: SourceLocation | string;
  score: number | string;
}

const DOCUMENT_COLUMNS = 'id, filename, format, sha256, size_bytes, embedding_model, chunk_count, created_at';

/** Rows per multi-row INSERT: 7 parameters each keeps a batch far below PostgreSQL's 65 535. */
const CHUNK_INSERT_BATCH = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Default HNSW search breadth. pgvector's own default is 40; the benchmark in
 * `scripts/bench-vector-search.ts` measured recall@20 of 97.7% at 40 and 99.9% at 100 on 50 000
 * rows, for about 0.2 ms more at p50 (see "Vector search benchmark" in the README).
 */
export const DEFAULT_EF_SEARCH = 100;

/** pgvector rejects `hnsw.ef_search` above 1000. */
export const MAX_EF_SEARCH = 1000;

export interface DocumentStoreOptions {
  /** `hnsw.ef_search` for similarity searches, 1 to 1000. Raised to k when a search asks for more rows. */
  efSearch?: number;
}

/** PostgreSQL persistence for documents, chunks and their embeddings (pgvector). */
export class DocumentStore {
  private readonly db: SqlClient;
  private readonly efSearch: number;

  constructor(db: SqlClient, options: DocumentStoreOptions = {}) {
    const efSearch = options.efSearch ?? DEFAULT_EF_SEARCH;
    if (!Number.isInteger(efSearch) || efSearch < 1 || efSearch > MAX_EF_SEARCH) {
      throw new Error(`efSearch must be an integer from 1 to ${MAX_EF_SEARCH}`);
    }
    this.db = db;
    this.efSearch = efSearch;
  }

  /**
   * Inserts a document and all its chunks in one transaction, so a failure never leaves a document
   * without chunks. If the same file was already stored for this embedding model (for example two
   * concurrent uploads of it), returns the existing document with `created: false`.
   */
  async insert(document: NewDocument): Promise<{ document: DocumentSummary; created: boolean }> {
    if (document.vectors.length !== document.chunks.length) {
      throw new Error(`got ${document.vectors.length} vectors for ${document.chunks.length} chunks`);
    }
    try {
      const summary = await this.db.transaction(async (tx) => {
        const [row] = await tx.query<DocumentRow>(
          `INSERT INTO documents (filename, format, sha256, size_bytes, embedding_model, chunk_count)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING ${DOCUMENT_COLUMNS}`,
          [
            document.filename,
            document.format,
            document.sha256,
            document.sizeBytes,
            document.embeddingModel,
            document.chunks.length,
          ],
        );
        await insertChunks(tx, row!.id, document);
        return toSummary(row!);
      });
      return { document: summary, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.findByHash(document.sha256, document.embeddingModel);
      if (existing === undefined) throw error;
      return { document: existing, created: false };
    }
  }

  async findByHash(sha256: string, embeddingModel: string): Promise<DocumentSummary | undefined> {
    const [row] = await this.db.query<DocumentRow>(
      `SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE sha256 = $1 AND embedding_model = $2`,
      [sha256, embeddingModel],
    );
    return row === undefined ? undefined : toSummary(row);
  }

  async get(id: string): Promise<DocumentSummary | undefined> {
    if (!UUID.test(id)) return undefined;
    const [row] = await this.db.query<DocumentRow>(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE id = $1`, [id]);
    return row === undefined ? undefined : toSummary(row);
  }

  /** Newest first. */
  async list(): Promise<DocumentSummary[]> {
    const rows = await this.db.query<DocumentRow>(
      `SELECT ${DOCUMENT_COLUMNS} FROM documents ORDER BY created_at DESC, id`,
    );
    return rows.map(toSummary);
  }

  /** Deletes a document and, through ON DELETE CASCADE, its chunks. Returns false if it did not exist. */
  async delete(id: string): Promise<boolean> {
    if (!UUID.test(id)) return false;
    const rows = await this.db.query<{ id: string }>('DELETE FROM documents WHERE id = $1 RETURNING id', [id]);
    return rows.length > 0;
  }

  /**
   * Top-k chunks by cosine similarity among the chunks embedded with `embeddingModel`. The cast to
   * `vector(N)`, the model filter and an ORDER BY on the bare distance are what let PostgreSQL use
   * the partial HNSW index created by `ensureVectorIndex`.
   *
   * The query runs in a transaction that first sets `hnsw.ef_search` for that transaction only.
   * An HNSW scan returns at most `ef_search` rows, so it is raised to k when k is larger: with
   * pgvector's default of 40, asking for 100 rerank candidates would silently return about 40.
   */
  async search(query: readonly number[], embeddingModel: string, k: number): Promise<RetrievedChunk[]> {
    if (k <= 0) return [];
    const dimensions = query.length;
    if (!Number.isInteger(dimensions) || dimensions < 1) throw new Error('query vector is empty');
    const efSearch = searchBreadth(this.efSearch, k);
    const literal = toVectorLiteral(query);
    const rows = await this.db.transaction(async (tx) => {
      await tx.query("SELECT set_config('hnsw.ef_search', $1, true)", [String(efSearch)]);
      return tx.query<ChunkRow>(vectorSearchSql(dimensions), [literal, embeddingModel, k]);
    });
    return rows.map((row) => ({
      score: Number(row.score),
      chunk: {
        document: row.filename,
        index: row.chunk_index,
        text: row.text,
        tokenCount: row.token_count,
        location: typeof row.location === 'string' ? (JSON.parse(row.location) as SourceLocation) : row.location,
      },
    }));
  }
}

async function insertChunks(tx: SqlExecutor, documentId: string, document: NewDocument): Promise<void> {
  for (let start = 0; start < document.chunks.length; start += CHUNK_INSERT_BATCH) {
    const params: unknown[] = [];
    const tuples: string[] = [];
    document.chunks.slice(start, start + CHUNK_INSERT_BATCH).forEach((chunk, offset) => {
      const vector = document.vectors[start + offset]!;
      const base = params.length;
      params.push(
        documentId,
        chunk.index,
        chunk.text,
        chunk.tokenCount,
        JSON.stringify(chunk.location),
        document.embeddingModel,
        toVectorLiteral(vector),
      );
      tuples.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}::jsonb, $${base + 6}, $${base + 7}::vector)`,
      );
    });
    await tx.query(
      `INSERT INTO chunks (document_id, chunk_index, text, token_count, location, embedding_model, embedding)
       VALUES ${tuples.join(', ')}`,
      params,
    );
  }
}

/** The `hnsw.ef_search` a search for k rows uses: the configured breadth, at least k, at most 1000. */
export function searchBreadth(efSearch: number, k: number): number {
  return Math.min(MAX_EF_SEARCH, Math.max(efSearch, Math.ceil(k)));
}

/**
 * The similarity query behind `DocumentStore.search`. Parameters: $1 query vector literal,
 * $2 embedding model, $3 k. Exported so the benchmark can EXPLAIN the exact SQL the API runs.
 */
export function vectorSearchSql(dimensions: number): string {
  if (!Number.isInteger(dimensions) || dimensions < 1) throw new Error('dimensions must be a positive integer');
  const cast = `vector(${dimensions})`;
  return `SELECT d.filename, c.chunk_index, c.text, c.token_count, c.location,
              1 - (c.embedding::${cast} <=> $1::${cast}) AS score
       FROM chunks c
       JOIN documents d ON d.id = c.document_id
       WHERE c.embedding_model = $2
       ORDER BY c.embedding::${cast} <=> $1::${cast}
       LIMIT $3`;
}

/** pgvector's text format, `[0.1,0.2,...]`. NaN or Infinity would be rejected by PostgreSQL anyway. */
export function toVectorLiteral(vector: readonly number[]): string {
  for (const value of vector) {
    if (!Number.isFinite(value)) throw new Error('vector contains a non-finite value');
  }
  return `[${vector.join(',')}]`;
}

function toSummary(row: DocumentRow): DocumentSummary {
  return {
    id: row.id,
    filename: row.filename,
    format: row.format,
    sha256: row.sha256,
    sizeBytes: Number(row.size_bytes),
    embeddingModel: row.embedding_model,
    chunkCount: Number(row.chunk_count),
    createdAt: new Date(row.created_at).toISOString(),
  };
}
