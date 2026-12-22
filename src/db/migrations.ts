import type { SqlClient } from './client.ts';

/**
 * Schema migrations, applied in order and recorded in `schema_migrations`. A migration is never
 * edited after it ships; a change to the schema is a new entry at the end of the list.
 */
export interface Migration {
  version: number;
  name: string;
  /** One SQL statement per entry (prepared statements cannot hold several). */
  statements: string[];
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'documents_and_chunks',
    statements: [
      'CREATE EXTENSION IF NOT EXISTS vector',
      `CREATE TABLE documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        filename text NOT NULL,
        format text NOT NULL CHECK (format IN ('pdf', 'docx', 'xlsx')),
        sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
        size_bytes integer NOT NULL CHECK (size_bytes >= 0),
        embedding_model text NOT NULL,
        chunk_count integer NOT NULL CHECK (chunk_count >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT documents_sha256_model_key UNIQUE (sha256, embedding_model)
      )`,
      `CREATE TABLE chunks (
        document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
        chunk_index integer NOT NULL CHECK (chunk_index >= 0),
        text text NOT NULL,
        token_count integer NOT NULL CHECK (token_count >= 0),
        location jsonb NOT NULL,
        embedding_model text NOT NULL,
        embedding vector NOT NULL,
        PRIMARY KEY (document_id, chunk_index)
      )`,
      'CREATE INDEX documents_created_at_idx ON documents (created_at DESC)',
    ],
  },
];

/** Arbitrary constant shared by every instance, so only one of them migrates at a time. */
const MIGRATION_LOCK_ID = 7_310_442_191;

/**
 * Applies pending migrations inside one transaction holding an advisory lock: two API instances
 * starting together cannot run the same migration twice, and a failed migration leaves no
 * half-built schema behind. Returns the versions it applied.
 */
export async function migrate(client: SqlClient, migrations: readonly Migration[] = MIGRATIONS): Promise<number[]> {
  return client.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const rows = await tx.query<{ version: number }>('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map((row) => Number(row.version)));

    const done: number[] = [];
    for (const migration of [...migrations].sort((a, b) => a.version - b.version)) {
      if (applied.has(migration.version)) continue;
      for (const statement of migration.statements) await tx.query(statement);
      await tx.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [migration.version, migration.name]);
      done.push(migration.version);
    }
    return done;
  });
}

/**
 * Embeddings from different models live in one `vector` column without a fixed length, which an
 * HNSW index cannot cover. pgvector's answer is a partial expression index per model: the column
 * is cast to `vector(N)` and only that model's rows are indexed. Queries must use the same cast
 * and filter (see `DocumentStore.search`) for the planner to pick the index.
 */
export async function ensureVectorIndex(client: SqlClient, model: string, dimensions: number): Promise<string> {
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 2000) {
    // 2000 is pgvector's limit for HNSW on the `vector` type.
    throw new Error(`cannot index ${dimensions}-dimensional vectors with HNSW (allowed: 1 to 2000)`);
  }
  const name = vectorIndexName(model);
  await client.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_ID]);
    await tx.query(
      `CREATE INDEX IF NOT EXISTS ${name} ON chunks
       USING hnsw ((embedding::vector(${dimensions})) vector_cosine_ops)
       WHERE embedding_model = ${quoteLiteral(model)}`,
    );
  });
  return name;
}

/** Index names must be identifiers, and model names contain ':' and '-'. */
export function vectorIndexName(model: string): string {
  const slug = model.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return `chunks_embedding_${slug}_hnsw`.slice(0, 63);
}

/** DDL cannot take bind parameters, so the model name is embedded as an escaped literal. */
function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
