import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '../src/ai/fake.ts';
import type { SqlClient } from '../src/db/client.ts';
import { ensureVectorIndex, migrate, MIGRATIONS, vectorIndexName } from '../src/db/migrations.ts';
import { addDocument, createPgVectorRetriever, prepareDatabase } from '../src/documents/service.ts';
import { DocumentStore, toVectorLiteral } from '../src/documents/store.ts';
import { InMemoryVectorIndex } from '../src/retrieval/vector-index.ts';
import { ingestDocument } from '../src/ingest/index.ts';
import type { SourcedChunk } from '../src/ingest/types.ts';
import { buildDocx } from './helpers/documents.ts';
import { databaseBackends } from './helpers/database.ts';

const CORPUS_DIR = join(import.meta.dirname, '..', 'data', 'corpus');

describe.each(databaseBackends())('DocumentStore on $name', ({ create }) => {
  let db: SqlClient;
  let store: DocumentStore;
  const provider = new FakeAiProvider();

  beforeEach(async () => {
    db = await create();
    await prepareDatabase(db, provider);
    store = new DocumentStore(db);
  });

  afterEach(async () => {
    await db.close();
  });

  it('applies migrations once and records them', async () => {
    expect(await migrate(db)).toEqual([]);
    const rows = await db.query<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
    expect(rows.map((row) => Number(row.version))).toEqual(MIGRATIONS.map((migration) => migration.version));
  });

  it('creates one partial HNSW index per embedding model, idempotently', async () => {
    await ensureVectorIndex(db, provider.name, provider.embeddingDimensions);
    const rows = await db.query<{ indexdef: string }>(
      'SELECT indexdef FROM pg_indexes WHERE tablename = $1 AND indexname = $2',
      ['chunks', vectorIndexName(provider.name)],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.indexdef).toMatch(/USING hnsw/);
    expect(rows[0]!.indexdef).toContain(`'${provider.name}'`);
    await expect(ensureVectorIndex(db, 'too-big', 3072)).rejects.toThrow(/1 to 2000/);
  });

  it('stores a document with its chunks and finds it by hash, id and in the list', async () => {
    const content = await buildDocx('Compressor CX-200 (fictitious)', [
      'Change the compressor oil every 2,000 operating hours.',
      'Drain the condensate from the air tank every day.',
    ]);
    const first = await addDocument(store, provider, 'cx-200.docx', content);
    expect(first.created).toBe(true);
    expect(first.document).toMatchObject({
      filename: 'cx-200.docx',
      format: 'docx',
      sizeBytes: content.length,
      embeddingModel: provider.name,
    });
    expect(first.document.chunkCount).toBeGreaterThan(0);
    expect(first.document.sha256).toMatch(/^[0-9a-f]{64}$/);

    expect(await store.get(first.document.id)).toEqual(first.document);
    expect(await store.list()).toEqual([first.document]);

    const again = await addDocument(store, provider, 'renamed-copy.docx', content);
    expect(again).toEqual({ document: first.document, created: false });
  });

  it('returns the existing document when two inserts of the same file race', async () => {
    const content = await buildDocx('Generator GX-9 (fictitious)', ['Test the battery every week.']);
    const ingested = await ingestDocument('gx-9.docx', content);
    const vectors = await provider.embed(
      ingested.chunks.map((chunk) => chunk.text),
      'document',
    );
    const input = {
      filename: 'gx-9.docx',
      format: ingested.format,
      sha256: 'a'.repeat(64),
      sizeBytes: content.length,
      embeddingModel: provider.name,
      chunks: ingested.chunks,
      vectors,
    };
    const results = await Promise.all([store.insert(input), store.insert(input)]);
    expect(results.map((result) => result.created).sort()).toEqual([false, true]);
    expect(results[0]!.document.id).toBe(results[1]!.document.id);
    const [count] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM chunks');
    expect(Number(count!.n)).toBe(ingested.chunks.length);
  });

  it('deletes a document together with its chunks', async () => {
    const content = await buildDocx('Forklift F-1 (fictitious)', ['Charge the battery when it reaches 20%.']);
    const { document } = await addDocument(store, provider, 'f-1.docx', content);
    expect(await store.delete(document.id)).toBe(true);
    expect(await store.delete(document.id)).toBe(false);
    expect(await store.get(document.id)).toBeUndefined();
    const [count] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM chunks');
    expect(Number(count!.n)).toBe(0);
  });

  it('treats malformed ids as not found instead of failing the query', async () => {
    expect(await store.get('not-a-uuid')).toBeUndefined();
    expect(await store.delete('not-a-uuid')).toBe(false);
  });

  it('ranks chunks exactly like the in-memory reference index on the fictitious corpus', async () => {
    const files = (await readdir(CORPUS_DIR)).filter((file) => /\.(pdf|docx|xlsx)$/.test(file)).sort();
    const reference = new InMemoryVectorIndex<SourcedChunk>(provider.embeddingDimensions);
    for (const file of files) {
      const content = await readFile(join(CORPUS_DIR, file));
      const { document } = await addDocument(store, provider, file, content);
      const ingested = await ingestDocument(file, content);
      const vectors = await provider.embed(
        ingested.chunks.map((chunk) => chunk.text),
        'document',
      );
      ingested.chunks.forEach((chunk, i) => reference.add({ ...chunk, document: document.filename }, vectors[i]!));
    }

    const retriever = createPgVectorRetriever(store, provider);
    for (const question of [
      'How often should the compressor oil be changed?',
      'What is the maximum load of the forklift?',
      'Qual a pressão máxima de trabalho?',
    ]) {
      const [query] = await provider.embed([question], 'query');
      const expected = reference.search(query!, 5);
      const actual = await retriever.search(question, 5);
      expect(actual).toHaveLength(expected.length);
      actual.forEach((hit, i) => {
        // Equal scores may come back in either order, so compare scores and the set of chunks.
        expect(hit.score).toBeCloseTo(expected[i]!.score, 5);
      });
      const key = (chunk: SourcedChunk) => `${chunk.document}#${chunk.index}`;
      const expectedTop = expected.filter((hit) => hit.score > expected.at(-1)!.score + 1e-9).map((hit) => key(hit.item));
      const actualKeys = actual.map((hit) => key(hit.chunk));
      for (const id of expectedTop) expect(actualKeys).toContain(id);
    }
  });

  it('only searches chunks embedded with the requested model', async () => {
    const other = new FakeAiProvider({ dimensions: 64 });
    await ensureVectorIndex(db, other.name, other.embeddingDimensions);
    const content = await buildDocx('Pump P-3 (fictitious)', ['Inspect the pump seal every month.']);
    await addDocument(store, other, 'p-3.docx', content);

    expect(await createPgVectorRetriever(store, provider).search('pump seal', 5)).toEqual([]);
    const hits = await createPgVectorRetriever(store, other).search('pump seal', 5);
    expect(hits[0]!.chunk).toMatchObject({ document: 'p-3.docx', location: { kind: 'body' } });
  });
});

describe('toVectorLiteral', () => {
  it('renders pgvector text format and rejects non-finite values', () => {
    expect(toVectorLiteral([0.5, -1, 0])).toBe('[0.5,-1,0]');
    expect(() => toVectorLiteral([1, Number.NaN])).toThrow(/non-finite/);
  });
});
