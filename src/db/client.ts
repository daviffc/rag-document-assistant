import pg from 'pg';

/**
 * The few database operations the store needs. Production uses node-postgres (`createPgClient`);
 * tests use PGlite, PostgreSQL compiled to WebAssembly, through the same interface, so the SQL that
 * runs in tests is the SQL that runs in production.
 */
export interface SqlExecutor {
  query<Row = Record<string, unknown>>(text: string, params?: readonly unknown[]): Promise<Row[]>;
}

export interface SqlClient extends SqlExecutor {
  /** Runs `work` in one transaction: COMMIT if it resolves, ROLLBACK if it throws. */
  transaction<T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export interface PgClientOptions {
  connectionString: string;
  /** Maximum pooled connections. Default 10. */
  max?: number;
}

/** A `SqlClient` backed by a node-postgres connection pool. */
export function createPgClient({ connectionString, max = 10 }: PgClientOptions): SqlClient {
  const pool = new pg.Pool({ connectionString, max });
  // An idle client that loses its connection emits 'error' on the pool; without a listener that
  // would crash the process. The next query simply gets a fresh connection.
  pool.on('error', () => {});

  return {
    async query<Row>(text: string, params: readonly unknown[] = []) {
      const result = await pool.query(text, [...params]);
      return result.rows as Row[];
    },
    async transaction<T>(work: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const tx: SqlExecutor = {
          async query<Row>(text: string, params: readonly unknown[] = []) {
            const result = await connection.query(text, [...params]);
            return result.rows as Row[];
          },
        };
        const value = await work(tx);
        await connection.query('COMMIT');
        return value;
      } catch (error) {
        await connection.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

/** SQLSTATE for unique_violation, raised when two uploads of the same file race. */
export const UNIQUE_VIOLATION = '23505';

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === UNIQUE_VIOLATION;
}
