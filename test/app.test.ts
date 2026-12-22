import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';

describe('GET /health', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('reports status, the active AI provider and that no database is configured', async () => {
    app = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent' }) });
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', provider: 'fake', reranker: 'none', database: 'not_configured' });
  });

  it('does not expose the document endpoints without a database', async () => {
    app = await buildApp({ config: loadConfig({ LOG_LEVEL: 'silent' }) });
    const response = await app.inject({ method: 'GET', url: '/documents' });
    expect(response.statusCode).toBe(404);
  });
});
