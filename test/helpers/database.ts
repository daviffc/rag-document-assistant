import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import { createPgClient, type SqlClient, type SqlExecutor } from '../../src/db/client.ts';

/**
 * A fresh in-process PostgreSQL (PGlite, with pgvector) behind the same `SqlClient` interface the
 * app uses. Each call returns an empty database, so tests never share state.
 */
export async function createTestDatabase(): Promise<SqlClient> {
  const db = await PGlite.create({ extensions: { vector } });
  const run = (target: Pick<PGlite, 'query'>): SqlExecutor => ({
    async query<Row>(text: string, params: readonly unknown[] = []) {
      const result = await target.query<Row>(text, [...params]);
      return result.rows;
    },
  });
  return {
    ...run(db),
    async transaction(work) {
      return db.transaction(async (tx) => work(run(tx)));
    },
    async close() {
      await db.close();
    },
  };
}

/**
 * CI also runs the store tests against a real PostgreSQL + pgvector server (a service container)
 * when TEST_DATABASE_URL is set. The tables are dropped first so every run starts clean.
 */
export async function createServerDatabase(url: string): Promise<SqlClient> {
  const db = createPgClient({ connectionString: url, max: 4 });
  await db.query('DROP TABLE IF EXISTS chunks, documents, schema_migrations CASCADE');
  return db;
}

export interface DatabaseBackend {
  name: string;
  create(): Promise<SqlClient>;
}

export function databaseBackends(): DatabaseBackend[] {
  const backends: DatabaseBackend[] = [{ name: 'PGlite', create: createTestDatabase }];
  const url = process.env.TEST_DATABASE_URL;
  if (url !== undefined && url !== '') {
    backends.push({ name: 'PostgreSQL server', create: () => createServerDatabase(url) });
  }
  return backends;
}

/** Builds a multipart/form-data body by hand, the way a browser or curl sends a file upload. */
export function multipartUpload(
  filename: string,
  content: Buffer,
  field = 'file',
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----test-boundary-${Math.random().toString(16).slice(2)}`;
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\n` +
        'Content-Type: application/octet-stream\r\n\r\n',
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
