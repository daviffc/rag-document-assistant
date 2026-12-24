import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '../src/ai/fake.ts';
import { AiProviderError, type AiProvider } from '../src/ai/types.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { SqlClient } from '../src/db/client.ts';
import { DocumentStore, prepareDatabase } from '../src/documents/index.ts';
import { apiKeyId } from '../src/http/auth.ts';
import { instrumentProvider, Metrics } from '../src/observability/metrics.ts';
import { resolveRequestId } from '../src/observability/request-id.ts';
import { buildPdf } from './helpers/documents.ts';
import { createTestDatabase, multipartUpload } from './helpers/database.ts';

const KEY = 'observability-test-key-0123456789';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('resolveRequestId', () => {
  it('reuses a safe incoming id and replaces anything else with a UUID', () => {
    expect(resolveRequestId('gateway-123:abc.def_9')).toBe('gateway-123:abc.def_9');
    expect(resolveRequestId(['first-id', 'second-id'])).toBe('first-id');
    expect(resolveRequestId(undefined)).toMatch(UUID);
    expect(resolveRequestId('')).toMatch(UUID);
    expect(resolveRequestId('has space')).toMatch(UUID);
    expect(resolveRequestId('line\nbreak')).toMatch(UUID);
    expect(resolveRequestId('x'.repeat(65))).toMatch(UUID);
  });
});

describe('instrumentProvider', () => {
  it('times successful and failed calls and passes results and errors through', async () => {
    const metrics = new Metrics({ processMetrics: false });
    const failing: AiProvider = {
      name: 'failing',
      embeddingDimensions: 3,
      embed: async () => [[1, 0, 0]],
      draftAnswer: async () => {
        throw new AiProviderError('failing', 'boom', { retryable: true });
      },
    };
    const provider = instrumentProvider(failing, metrics);
    expect(provider).toMatchObject({ name: 'failing', embeddingDimensions: 3 });
    expect(await provider.embed(['a'], 'query')).toEqual([[1, 0, 0]]);
    await expect(provider.draftAnswer({ question: 'q', passages: [] })).rejects.toBeInstanceOf(AiProviderError);

    const text = await metrics.render();
    expect(text).toContain('rag_ai_request_duration_seconds_count{provider="failing",operation="embed_query",outcome="success"} 1');
    expect(text).toContain('rag_ai_request_duration_seconds_count{provider="failing",operation="draft_answer",outcome="error"} 1');
  });
});

describe('logs, metrics and health checks over HTTP', () => {
  let app: FastifyInstance;
  let db: SqlClient | undefined;

  afterEach(async () => {
    await app.close();
    await db?.close();
    db = undefined;
  });

  async function startWithDatabase(lines: string[] = []): Promise<Metrics> {
    const provider = new FakeAiProvider();
    db = await createTestDatabase();
    await prepareDatabase(db, provider);
    const metrics = new Metrics({ processMetrics: false });
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'info', API_KEYS: KEY }),
      services: { db, store: new DocumentStore(db), provider },
      metrics,
      logStream: { write: (line) => lines.push(line) },
    });
    return metrics;
  }

  it('echoes the correlation id and writes it, with the key id, on every log line of the request', async () => {
    const lines: string[] = [];
    await startWithDatabase(lines);
    const response = await app.inject({
      method: 'GET',
      url: '/documents',
      headers: { authorization: `Bearer ${KEY}`, 'x-request-id': 'trace-42' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['x-request-id']).toBe('trace-42');

    const logs = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((log) => log.reqId === 'trace-42');
    expect(logs.map((log) => log.msg)).toEqual(['incoming request', 'request completed']);
    expect(logs[1]).toMatchObject({ apiKeyId: apiKeyId(KEY) });
    expect(lines.join('\n')).not.toContain(KEY);
  });

  it('generates a correlation id when the client sends none, also on rejected requests', async () => {
    await startWithDatabase();
    const response = await app.inject({ method: 'GET', url: '/documents' });
    expect(response.statusCode).toBe(401);
    expect(response.headers['x-request-id']).toMatch(UUID);
  });

  it('counts uploads, answers and HTTP requests by route pattern, and serves /metrics without a key', async () => {
    await startWithDatabase();
    const auth = { authorization: `Bearer ${KEY}` };
    const { payload, headers } = multipartUpload(
      'manual.pdf',
      await buildPdf([['Fictitious manual. Change the compressor oil every 2000 operating hours.']]),
    );
    expect((await app.inject({ method: 'POST', url: '/documents', payload, headers: { ...headers, ...auth } })).statusCode).toBe(201);
    expect((await app.inject({ method: 'POST', url: '/documents', payload, headers: { ...headers, ...auth } })).statusCode).toBe(200);
    const answered = await app.inject({
      method: 'POST',
      url: '/questions',
      headers: auth,
      payload: { question: 'How often should I change the compressor oil?' },
    });
    expect(answered.json()).toMatchObject({ status: 'answered' });
    const refused = await app.inject({ method: 'POST', url: '/questions', headers: auth, payload: { question: 'Who painted the Mona Lisa?' } });
    expect(refused.json()).toMatchObject({ status: 'refused', reason: 'not_in_documents' });
    await app.inject({ method: 'GET', url: '/documents/00000000-0000-4000-8000-000000000000', headers: auth });

    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    const text = response.body;
    expect(text).toContain('rag_documents_uploaded_total{format="pdf",result="created"} 1');
    expect(text).toContain('rag_documents_uploaded_total{format="pdf",result="duplicate"} 1');
    expect(text).toContain('rag_answers_total{status="answered",reason="none"} 1');
    expect(text).toContain('rag_answers_total{status="refused",reason="not_in_documents"} 1');
    expect(text).toContain('http_request_duration_seconds_count{method="POST",route="/questions",status_code="200"} 2');
    // The pattern, not the raw URL with the id, so ids never become label values.
    expect(text).toContain('http_request_duration_seconds_count{method="GET",route="/documents/:id",status_code="404"} 1');
    expect(text).toContain('rag_ai_request_duration_seconds_count{provider="fake-hash-256",operation="embed_query",outcome="success"} 2');
  });

  it('labels requests that match no route as "unmatched"', async () => {
    const metrics = new Metrics({ processMetrics: false });
    app = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent' }), metrics });
    await app.inject({ method: 'GET', url: '/does-not-exist/123' });
    expect(await metrics.render()).toContain('http_request_duration_seconds_count{method="GET",route="unmatched",status_code="404"} 1');
  });

  it('keeps liveness up while readiness reports the database outage', async () => {
    const broken: SqlClient = {
      query: async () => {
        throw new Error('connection refused');
      },
      transaction: async () => {
        throw new Error('connection refused');
      },
      close: async () => {},
    };
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'silent', API_KEYS: KEY }),
      services: { db: broken, store: new DocumentStore(broken), provider: new FakeAiProvider() },
    });
    const live = await app.inject({ method: 'GET', url: '/health/live' });
    expect(live.statusCode).toBe(200);
    expect(live.json()).toEqual({ status: 'ok' });

    for (const url of ['/health/ready', '/health']) {
      const ready = await app.inject({ method: 'GET', url });
      expect(ready.statusCode).toBe(503);
      expect(ready.json()).toMatchObject({ status: 'degraded', database: 'unavailable' });
    }
  });

  it('requires the metrics token on /metrics when METRICS_TOKEN is set, and accepts no API key there', async () => {
    const token = 'metrics-token-0123456789abcdef';
    app = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent', API_KEYS: KEY, METRICS_TOKEN: token }) });

    const anonymous = await app.inject({ method: 'GET', url: '/metrics' });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.headers['www-authenticate']).toBe('Bearer');
    expect(anonymous.json()).toMatchObject({ error: 'invalid_metrics_token' });

    for (const authorization of [`Bearer ${KEY}`, `Bearer ${token}x`, `Basic ${token}`]) {
      const refused = await app.inject({ method: 'GET', url: '/metrics', headers: { authorization } });
      expect(refused.statusCode).toBe(401);
    }

    const allowed = await app.inject({ method: 'GET', url: '/metrics', headers: { authorization: `Bearer ${token}` } });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.body).toContain('http_request_duration_seconds');

    // Health checks stay public: load balancers send no credentials.
    expect((await app.inject({ method: 'GET', url: '/health/live' })).statusCode).toBe(200);
  });

  it('includes Node.js process metrics by default', async () => {
    app = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent' }) });
    const response = await app.inject({ method: 'GET', url: '/metrics' });
    expect(response.body).toContain('process_cpu_user_seconds_total');
    expect(response.body).toContain('nodejs_eventloop_lag_seconds');
  });
});
