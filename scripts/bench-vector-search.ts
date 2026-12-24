/**
 * Vector search benchmark: insert throughput, query latency and HNSW recall on PostgreSQL + pgvector.
 *
 *   BENCH_DATABASE_URL=postgres://user:pass@host:5432/scratch npm run bench:vector
 *   npm run bench:vector -- --sizes 10000,50000 --queries 200 --dims 768 --k 20
 *   npm run bench:vector -- --pglite --sizes 2000   (quick local check; PGlite is not a server)
 *
 * WARNING: it drops the `documents`, `chunks` and `schema_migrations` tables of the target database
 * before each size. Point it at a scratch database, never at one with data you want to keep.
 *
 * For each size it creates the schema the API uses (`migrate` + `ensureVectorIndex`), inserts
 * synthetic clustered embeddings through `DocumentStore.insert` (the upload path, with the HNSW
 * index already present), then runs the same queries with `DocumentStore.search`:
 *   - exact: index scans disabled, so PostgreSQL compares the query with every row;
 *   - hnsw ef_search=N: the approximate index with a given search breadth (40 is pgvector's default).
 * It reports p50/p95 latency (client side, including the round trip) and recall@k of each HNSW
 * setting against the exact result. It fails if the planner does not use the HNSW index for the
 * production query, because then the index would be dead weight.
 *
 * Output: a Markdown report on stdout, appended to $GITHUB_STEP_SUMMARY in GitHub Actions, plus one
 * `::notice` annotation per size so the numbers can be read from the check run.
 */
import { cpus } from 'node:os';
import { appendFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createPgClient, type SqlClient, type SqlExecutor } from '../src/db/client.ts';
import { ensureVectorIndex, migrate, vectorIndexName } from '../src/db/migrations.ts';
import { DocumentStore, toVectorLiteral, vectorSearchSql } from '../src/documents/store.ts';
import type { Chunk } from '../src/ingest/types.ts';
import { ClusteredVectors, mean, percentile, recall } from './bench/stats.ts';

const { values: args } = parseArgs({
  options: {
    sizes: { type: 'string', default: '10000,50000' },
    queries: { type: 'string', default: '200' },
    dims: { type: 'string', default: '768' },
    k: { type: 'string', default: '20' },
    'ef-search': { type: 'string', default: '40,100,200' },
    pglite: { type: 'boolean', default: false },
  },
});

const positive = (name: string, text: string): number => {
  const value = Number(text);
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a positive integer, got "${text}"`);
  return value;
};
const sizes = args.sizes.split(',').map((s) => positive('sizes', s.trim()));
const queryCount = positive('queries', args.queries);
const dimensions = positive('dims', args.dims);
const k = positive('k', args.k);
const efSearchValues = args['ef-search'].split(',').map((s) => positive('ef-search', s.trim()));

const MODEL = `bench-${dimensions}`;
const CHUNKS_PER_DOCUMENT = 500;
const WARMUP_QUERIES = 10;
const SEED = 20_261_224;

interface ModeResult {
  mode: string;
  p50: number;
  p95: number;
  meanMs: number;
  recall: number | undefined;
  usesIndex: boolean;
}

interface SizeResult {
  rows: number;
  insertSeconds: number;
  results: ModeResult[];
}

async function openDatabase(): Promise<SqlClient> {
  if (args.pglite) {
    const { PGlite } = await import('@electric-sql/pglite');
    const { vector } = await import('@electric-sql/pglite-pgvector');
    const db = await PGlite.create({ extensions: { vector } });
    const run = (target: Pick<typeof db, 'query'>): SqlExecutor => ({
      async query<Row>(text: string, params: readonly unknown[] = []) {
        return (await target.query<Row>(text, [...params])).rows;
      },
    });
    return {
      ...run(db),
      transaction: (work) => db.transaction(async (tx) => work(run(tx))),
      close: () => db.close(),
    };
  }
  const url = process.env.BENCH_DATABASE_URL;
  if (url === undefined || url === '') {
    throw new Error('set BENCH_DATABASE_URL to a scratch PostgreSQL + pgvector database (its tables are dropped), or pass --pglite');
  }
  return createPgClient({ connectionString: url, max: 2 });
}

/**
 * A store whose queries all run on one transaction, so `SET LOCAL` applies to them. `efSearch` is
 * what the store itself sets before each search, as it does in the API.
 */
function storeOn(tx: SqlExecutor, efSearch?: number): DocumentStore {
  return new DocumentStore(
    {
      ...tx,
      transaction: (work) => work(tx),
      close: async () => {},
    },
    { efSearch },
  );
}

async function resetSchema(db: SqlClient): Promise<void> {
  await db.query('DROP TABLE IF EXISTS chunks, documents, schema_migrations CASCADE');
  await migrate(db);
  await ensureVectorIndex(db, MODEL, dimensions);
}

async function insertRows(db: SqlClient, rows: number, vectors: ClusteredVectors): Promise<number> {
  const store = new DocumentStore(db);
  const started = performance.now();
  for (let doc = 0; doc * CHUNKS_PER_DOCUMENT < rows; doc++) {
    const count = Math.min(CHUNKS_PER_DOCUMENT, rows - doc * CHUNKS_PER_DOCUMENT);
    const chunks: Chunk[] = Array.from({ length: count }, (_, index) => ({
      index,
      text: `synthetic chunk ${doc}-${index}`,
      tokenCount: 4,
      location: { kind: 'body' },
    }));
    await store.insert({
      filename: `synthetic-${doc}.docx`,
      format: 'docx',
      sha256: doc.toString(16).padStart(64, '0'),
      sizeBytes: 0,
      embeddingModel: MODEL,
      chunks,
      vectors: chunks.map(() => vectors.next()),
    });
  }
  const seconds = (performance.now() - started) / 1000;
  await db.query('ANALYZE chunks');
  return seconds;
}

/** Runs every query in one transaction after `settings`; returns latencies and result ids. */
async function runMode(
  db: SqlClient,
  settings: string[],
  queries: readonly number[][],
  efSearch?: number,
): Promise<{ latencies: number[]; ids: string[][]; usesIndex: boolean }> {
  return db.transaction(async (tx) => {
    for (const setting of settings) await tx.query(setting);
    const store = storeOn(tx, efSearch);
    const plan = await tx.query<Record<string, unknown>>(`EXPLAIN ${vectorSearchSql(dimensions)}`, [
      toVectorLiteral(queries[0]!),
      MODEL,
      k,
    ]);
    const planText = plan.map((row) => String(Object.values(row)[0])).join('\n');
    const usesIndex = planText.includes(vectorIndexName(MODEL));

    for (const query of queries.slice(0, WARMUP_QUERIES)) await store.search(query, MODEL, k);
    const latencies: number[] = [];
    const ids: string[][] = [];
    for (const query of queries) {
      const started = performance.now();
      const hits = await store.search(query, MODEL, k);
      latencies.push(performance.now() - started);
      ids.push(hits.map((hit) => `${hit.chunk.document}#${hit.chunk.index}`));
    }
    return { latencies, ids, usesIndex };
  });
}

async function benchmarkSize(db: SqlClient, rows: number): Promise<SizeResult> {
  await resetSchema(db);
  const vectors = new ClusteredVectors({ dimensions, clusters: 200, spread: 1, seed: SEED });
  const insertSeconds = await insertRows(db, rows, vectors);
  const queries = Array.from({ length: queryCount }, () => vectors.next());

  const exact = await runMode(db, ['SET LOCAL enable_indexscan = off'], queries);
  const results: ModeResult[] = [
    {
      mode: 'exact (no index)',
      p50: percentile(exact.latencies, 50),
      p95: percentile(exact.latencies, 95),
      meanMs: mean(exact.latencies),
      recall: undefined,
      usesIndex: exact.usesIndex,
    },
  ];
  for (const ef of efSearchValues) {
    const run = await runMode(db, [`SET LOCAL hnsw.ef_search = ${ef}`], queries, ef);
    results.push({
      mode: `hnsw ef_search=${ef}`,
      p50: percentile(run.latencies, 50),
      p95: percentile(run.latencies, 95),
      meanMs: mean(run.latencies),
      recall: mean(run.ids.map((ids, i) => recall(exact.ids[i]!, ids))),
      usesIndex: run.usesIndex,
    });
  }
  return { rows, insertSeconds, results };
}

const ms = (value: number): string => value.toFixed(2);
const plan = (r: ModeResult): string => (r.usesIndex ? 'HNSW index' : 'sequential scan');

/**
 * The planner may prefer a sequential scan on a small table (it is cheap there, and exact), so a
 * missing index scan is only an error at the largest size with the first (default) ef_search.
 * The exact mode must never touch the index, or its "exact" results would not be exact.
 */
function checkPlans(results: readonly SizeResult[]): void {
  for (const size of results) {
    if (size.results[0]!.usesIndex) throw new Error(`exact mode used the HNSW index at ${size.rows} rows`);
  }
  const largest = results.reduce((a, b) => (b.rows > a.rows ? b : a));
  if (!largest.results[1]!.usesIndex) {
    throw new Error(
      `the planner did not use ${vectorIndexName(MODEL)} at ${largest.rows} rows with ${largest.results[1]!.mode}: the index is not serving the API's query`,
    );
  }
}

async function main(): Promise<void> {
  const db = await openDatabase();
  try {
    const [server] = await db.query<{ version: string }>('SELECT version()');
    await db.query('CREATE EXTENSION IF NOT EXISTS vector');
    const [extension] = await db.query<{ extversion: string }>("SELECT extversion FROM pg_extension WHERE extname = 'vector'");
    const cpu = cpus();
    const environment = [
      `Database: ${args.pglite ? 'PGlite (WebAssembly, in-process)' : 'PostgreSQL server'}; ${server?.version ?? 'unknown'}; pgvector ${extension?.extversion ?? 'unknown'}`,
      `Client: Node.js ${process.version}, ${cpu.length} x ${cpu[0]?.model.trim() ?? 'unknown CPU'}`,
      `Data: synthetic clustered unit vectors (200 clusters, seed ${SEED}), ${dimensions} dimensions, ${queryCount} queries (+${WARMUP_QUERIES} warm-up), k = ${k}`,
    ];

    const sizeResults: SizeResult[] = [];
    for (const rows of sizes) {
      console.error(`benchmarking ${rows} rows...`);
      sizeResults.push(await benchmarkSize(db, rows));
    }

    const lines = [
      '## Vector search benchmark',
      '',
      ...environment.map((line) => `- ${line}`),
      '',
      '| Rows | Insert (rows/s, HNSW index present) | Mode | Plan | p50 (ms) | p95 (ms) | Mean (ms) | Recall@k vs exact |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      ...sizeResults.flatMap(({ rows, insertSeconds, results }) =>
        results.map(
          (r, i) =>
            `| ${i === 0 ? rows : ''} | ${i === 0 ? Math.round(rows / insertSeconds) : ''} | ${r.mode} | ${plan(r)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.meanMs)} | ${r.recall === undefined ? '—' : `${(r.recall * 100).toFixed(1)}%`} |`,
        ),
      ),
      '',
    ];
    const report = lines.join('\n');
    console.log(report);
    checkPlans(sizeResults);

    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::notice title=Benchmark environment::${environment.join(' | ')}`);
      for (const { rows, insertSeconds, results } of sizeResults) {
        const parts = results.map(
          (r) => `${r.mode} (${plan(r)}): p50 ${ms(r.p50)} ms, p95 ${ms(r.p95)} ms${r.recall === undefined ? '' : `, recall ${(r.recall * 100).toFixed(1)}%`}`,
        );
        console.log(`::notice title=Vector search (${rows} rows)::insert ${Math.round(rows / insertSeconds)} rows/s | ${parts.join(' | ')}`);
      }
    }
  } finally {
    await db.close();
  }
}

await main();
