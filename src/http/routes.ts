import multipart from '@fastify/multipart';
import type { FastifyError, FastifyInstance, FastifyReply } from 'fastify';
import { answerQuestion } from '../answer/answer.ts';
import { createRerankingRetriever } from '../answer/retrievers.ts';
import { AiProviderError, type AiProvider } from '../ai/types.ts';
import { addDocument, createPgVectorRetriever } from '../documents/service.ts';
import type { DocumentStore } from '../documents/store.ts';
import { IngestionError, type IngestionErrorCode } from '../ingest/errors.ts';
import type { Metrics } from '../observability/metrics.ts';
import type { Reranker } from '../retrieval/rerank.ts';

export interface ApiServices {
  store: DocumentStore;
  provider: AiProvider;
}

export interface ApiOptions extends ApiServices {
  /** Largest accepted upload, in bytes. */
  maxUploadBytes: number;
  /** Passages sent to the model when the request does not choose `k`. */
  defaultTopK: number;
  /** Optional second retrieval stage, applied to `rerankCandidates` pgvector hits. */
  reranker?: Reranker;
  /** Chunks fetched from pgvector before reranking. Ignored without a reranker. Default 20. */
  rerankCandidates?: number;
  /** Business counters (answers by outcome, uploads by format). Optional so unit tests can skip it. */
  metrics?: Metrics;
}

/** Every error response has this shape, so clients can switch on `error`. */
export interface ErrorBody {
  error: string;
  message: string;
}

const INGESTION_STATUS: Record<IngestionErrorCode, number> = {
  unsupported_format: 415,
  corrupt_document: 422,
  empty_document: 422,
};

const MAX_K = 20;
const MAX_FILENAME_LENGTH = 255;

const documentIdParams = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', format: 'uuid' } },
} as const;

/**
 * The document and question endpoints:
 *
 * - `POST /documents` (multipart, field `file`): index a PDF, DOCX or XLSX. 201 when new, 200 when
 *   the same file was already indexed.
 * - `GET /documents`, `GET /documents/:id`, `DELETE /documents/:id`
 * - `POST /questions` `{ "question": "...", "k": 5 }`: a cited answer or a refusal.
 */
export async function registerApiRoutes(app: FastifyInstance, options: ApiOptions): Promise<void> {
  const { store, provider } = options;
  const dense = createPgVectorRetriever(store, provider);
  const retriever =
    options.reranker === undefined ? dense : createRerankingRetriever(dense, options.reranker, options.rerankCandidates ?? 20);

  await app.register(multipart, {
    limits: { fileSize: options.maxUploadBytes, files: 1, fields: 5 },
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof IngestionError) {
      return sendError(reply, INGESTION_STATUS[error.code], error.code, error.message);
    }
    if (error instanceof AiProviderError) {
      request.log.error({ err: error }, 'AI provider call failed');
      return error.retryable
        ? sendError(reply, 503, 'ai_provider_unavailable', 'The AI provider is unavailable, try again later.')
        : sendError(reply, 502, 'ai_provider_error', 'The AI provider returned an error.');
    }
    if (error.statusCode === 429) {
      return sendError(reply, 429, 'rate_limited', error.message);
    }
    if (error.validation !== undefined) {
      return sendError(reply, 400, 'invalid_request', error.message);
    }
    if (error.code === 'FST_REQ_FILE_TOO_LARGE') {
      return sendError(reply, 413, 'file_too_large', `Files larger than ${options.maxUploadBytes} bytes are not accepted.`);
    }
    if (error.code === 'FST_INVALID_MULTIPART_CONTENT_TYPE') {
      return sendError(reply, 415, 'multipart_required', 'Send the file as multipart/form-data in the field "file".');
    }
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      request.log.error({ err: error }, 'request failed');
      return sendError(reply, 500, 'internal_error', 'Internal server error.');
    }
    return sendError(reply, status, 'bad_request', error.message);
  });

  app.post('/documents', async (request, reply) => {
    const file = await request.file();
    if (file === undefined || file.fieldname !== 'file') {
      return sendError(reply, 400, 'missing_file', 'Send the document in the multipart field "file".');
    }
    // toBuffer() throws FST_REQ_FILE_TOO_LARGE once the stream passes the limit.
    const content = await file.toBuffer();
    const filename = cleanFilename(file.filename);
    if (filename === '') return sendError(reply, 400, 'missing_filename', 'The uploaded file has no name.');

    const { document, created } = await addDocument(store, provider, filename, content);
    options.metrics?.documents.inc({ format: document.format, result: created ? 'created' : 'duplicate' });
    request.log.info(
      { documentId: document.id, format: document.format, chunkCount: document.chunkCount, duplicate: !created },
      'document uploaded',
    );
    return reply.code(created ? 201 : 200).send({ ...document, duplicate: !created });
  });

  app.get('/documents', async () => ({ documents: await store.list() }));

  app.get<{ Params: { id: string } }>('/documents/:id', { schema: { params: documentIdParams } }, async (request, reply) => {
    const document = await store.get(request.params.id);
    if (document === undefined) return sendError(reply, 404, 'document_not_found', 'No document with this id.');
    return document;
  });

  app.delete<{ Params: { id: string } }>('/documents/:id', { schema: { params: documentIdParams } }, async (request, reply) => {
    const deleted = await store.delete(request.params.id);
    if (!deleted) return sendError(reply, 404, 'document_not_found', 'No document with this id.');
    return reply.code(204).send();
  });

  app.post<{ Body: { question: string; k?: number } }>(
    '/questions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['question'],
          properties: {
            question: { type: 'string', minLength: 1, maxLength: 2000, pattern: '\\S' },
            k: { type: 'integer', minimum: 1, maximum: MAX_K },
          },
        },
      },
    },
    async (request) => {
      const { question, k = options.defaultTopK } = request.body;
      const result = await answerQuestion(question, { retriever, provider, k });
      const reason = result.status === 'refused' ? result.reason : 'none';
      options.metrics?.answers.inc({ status: result.status, reason });
      // The question text is not logged: it may contain personal or confidential data.
      request.log.info({ status: result.status, reason, k, citations: result.citations.length }, 'question answered');
      return result;
    },
  );
}

function sendError(reply: FastifyReply, status: number, error: string, message: string): FastifyReply {
  const body: ErrorBody = { error, message };
  return reply.code(status).send(body);
}

/** Browsers may send a full path ("C:\\Users\\...\\manual.pdf"); keep only the file name. */
export function cleanFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  // Control characters would end up in logs and in citations shown to the model.
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_FILENAME_LENGTH);
}
