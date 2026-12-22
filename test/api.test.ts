import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '../src/ai/fake.ts';
import { AiProviderError, type AiProvider } from '../src/ai/types.ts';
import { NOT_FOUND_MESSAGE } from '../src/answer/answer.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { SqlClient } from '../src/db/client.ts';
import { DocumentStore, prepareDatabase } from '../src/documents/index.ts';
import { cleanFilename } from '../src/http/routes.ts';
import { buildDocx, buildPdf } from './helpers/documents.ts';
import { createTestDatabase, multipartUpload } from './helpers/database.ts';

describe('document and question API', () => {
  let db: SqlClient;
  let app: FastifyInstance;

  async function start(provider: AiProvider = new FakeAiProvider(), env: Record<string, string> = {}): Promise<void> {
    db = await createTestDatabase();
    await prepareDatabase(db, provider);
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'silent', ...env }),
      services: { db, store: new DocumentStore(db), provider },
    });
  }

  async function upload(filename: string, content: Buffer) {
    const { payload, headers } = multipartUpload(filename, content);
    return app.inject({ method: 'POST', url: '/documents', payload, headers });
  }

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  describe('with the fake provider', () => {
    beforeEach(async () => {
      await start();
    });

    it('reports the database as healthy', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.json()).toEqual({ status: 'ok', provider: 'fake', reranker: 'none', database: 'ok' });
    });

    it('indexes an upload, answers from it with a citation and refuses what it does not cover', async () => {
      const pdf = await buildPdf([
        ['Ventura VX-30 compressor (fictitious manual).', 'Safety: always release the tank pressure before maintenance.'],
        ['Maintenance: change the compressor oil every 2000 operating hours.'],
      ]);
      const created = await upload('vx-30.pdf', pdf);
      expect(created.statusCode).toBe(201);
      const document = created.json();
      expect(document).toMatchObject({ filename: 'vx-30.pdf', format: 'pdf', duplicate: false });
      expect(document.chunkCount).toBeGreaterThan(0);

      const answered = await app.inject({
        method: 'POST',
        url: '/questions',
        payload: { question: 'How often should I change the compressor oil?' },
      });
      expect(answered.statusCode).toBe(200);
      const answer = answered.json();
      expect(answer.status).toBe('answered');
      expect(answer.answer).toContain('2000 operating hours');
      expect(answer.citations[0]).toMatchObject({ document: 'vx-30.pdf', location: { kind: 'page', page: 2 } });

      const refused = await app.inject({
        method: 'POST',
        url: '/questions',
        payload: { question: 'Who won the football world cup in 1970?', k: 3 },
      });
      expect(refused.json()).toEqual({ status: 'refused', answer: NOT_FOUND_MESSAGE, citations: [], reason: 'not_in_documents' });
    });

    it('refuses without passages when nothing is indexed', async () => {
      const response = await app.inject({ method: 'POST', url: '/questions', payload: { question: 'Any manual here?' } });
      expect(response.json()).toMatchObject({ status: 'refused', reason: 'no_passages' });
    });

    it('returns the existing document with 200 when the same file is uploaded again', async () => {
      const docx = await buildDocx('Pump HB-7 (fictitious)', ['Inspect the seal monthly.']);
      const first = (await upload('hb-7.docx', docx)).json();
      const second = await upload('C:\\Users\\someone\\Downloads\\hb-7 copy.docx', docx);
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({ ...first, duplicate: true });
    });

    it('lists, reads and deletes documents', async () => {
      const docx = await buildDocx('Generator GD-150 (fictitious)', ['Run the generator for 15 minutes every week.']);
      const { id } = (await upload('gd-150.docx', docx)).json();

      const list = await app.inject({ method: 'GET', url: '/documents' });
      expect(list.json().documents.map((doc: { id: string }) => doc.id)).toEqual([id]);
      expect((await app.inject({ method: 'GET', url: `/documents/${id}` })).json()).toMatchObject({ id, filename: 'gd-150.docx' });

      expect((await app.inject({ method: 'DELETE', url: `/documents/${id}` })).statusCode).toBe(204);
      const missing = await app.inject({ method: 'GET', url: `/documents/${id}` });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toEqual({ error: 'document_not_found', message: 'No document with this id.' });
      expect((await app.inject({ method: 'DELETE', url: `/documents/${id}` })).statusCode).toBe(404);
    });

    it('rejects a malformed document id with 400', async () => {
      const response = await app.inject({ method: 'GET', url: '/documents/123' });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('invalid_request');
    });

    it.each([
      ['an unsupported extension', 'notes.txt', Buffer.from('plain text'), 415, 'unsupported_format'],
      ['a file whose content does not match its extension', 'fake.pdf', Buffer.from('not a pdf at all'), 422, 'corrupt_document'],
    ])('rejects %s', async (_label, filename, content, status, error) => {
      const response = await upload(filename, content);
      expect(response.statusCode).toBe(status);
      expect(response.json().error).toBe(error);
    });

    it('rejects a request without the file field', async () => {
      const { payload, headers } = multipartUpload('manual.pdf', Buffer.from('%PDF'), 'document');
      const response = await app.inject({ method: 'POST', url: '/documents', payload, headers });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('missing_file');
    });

    it('rejects an upload that is not multipart', async () => {
      const response = await app.inject({ method: 'POST', url: '/documents', payload: { file: 'x' } });
      expect(response.statusCode).toBe(415);
      expect(response.json().error).toBe('multipart_required');
    });

    it.each([
      [{}],
      [{ question: '   ' }],
      [{ question: 'ok?', k: 0 }],
      [{ question: 'ok?', k: 21 }],
      [{ question: 'x'.repeat(2001) }],
    ])('rejects the invalid question body %j', async (payload) => {
      const response = await app.inject({ method: 'POST', url: '/questions', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('invalid_request');
    });
  });

  it('rejects uploads above MAX_UPLOAD_MB with 413', async () => {
    await start(new FakeAiProvider(), { MAX_UPLOAD_MB: '1' });
    const response = await upload('big.pdf', Buffer.alloc(1024 * 1024 + 1, 0x20));
    expect(response.statusCode).toBe(413);
    expect(response.json().error).toBe('file_too_large');
  });

  it('answers through the lexical reranker when RERANKER=lexical', async () => {
    await start(new FakeAiProvider(), { RERANKER: 'lexical', RERANK_CANDIDATES: '10' });
    expect((await app.inject({ method: 'GET', url: '/health' })).json()).toMatchObject({ reranker: 'lexical' });
    await upload('gx.docx', await buildDocx('Generator GX (fictitious)', ['Check the coolant level daily.', 'Change the air filter every 250 hours.']));
    const response = await app.inject({ method: 'POST', url: '/questions', payload: { question: 'How often to change the air filter?', k: 1 } });
    expect(response.json()).toMatchObject({ status: 'answered', citations: [{ document: 'gx.docx' }] });
    expect(response.json().answer).toContain('250 hours');
  });

  it.each([
    [true, 503, 'ai_provider_unavailable'],
    [false, 502, 'ai_provider_error'],
  ])('maps AI provider failures (retryable=%s) to %i', async (retryable, status, error) => {
    const fake = new FakeAiProvider();
    const failing: AiProvider = {
      name: fake.name,
      embeddingDimensions: fake.embeddingDimensions,
      embed: (texts, task) => fake.embed(texts, task),
      draftAnswer: async () => {
        throw new AiProviderError('scripted', 'boom', { status: retryable ? 503 : 400, retryable });
      },
    };
    await start(failing);
    await upload('gx.docx', await buildDocx('Generator (fictitious)', ['Check the coolant level daily.']));
    const response = await app.inject({ method: 'POST', url: '/questions', payload: { question: 'coolant level?' } });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBe(error);
  });
});

describe('cleanFilename', () => {
  it('keeps only the base name and drops control characters', () => {
    expect(cleanFilename('C:\\docs\\manual.pdf')).toBe('manual.pdf');
    expect(cleanFilename('/tmp/a/b.xlsx')).toBe('b.xlsx');
    expect(cleanFilename('bad\u0000name\n.docx')).toBe('badname.docx');
    expect(cleanFilename('x'.repeat(300) + '.pdf')).toHaveLength(255);
  });
});
