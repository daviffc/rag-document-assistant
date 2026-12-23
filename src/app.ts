import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import type { SqlClient } from './db/client.ts';
import { registerApiRoutes, type ApiServices } from './http/routes.ts';
import { LexicalReranker } from './retrieval/rerank.ts';

export interface AppOptions {
  config: Config;
  /**
   * Store and AI provider for the document and question endpoints. Without them only `/health` is
   * served, which keeps the app testable without a database.
   */
  services?: ApiServices & { db: SqlClient };
}

/**
 * Builds the Fastify application without starting it, so tests can use `app.inject()`
 * and never open a real port.
 */
export async function buildApp({ config, services }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
    bodyLimit: 1024 * 1024,
  });

  app.get('/health', async (_request, reply) => {
    if (services === undefined) {
      return { status: 'ok', provider: config.AI_PROVIDER, reranker: config.RERANKER, database: 'not_configured' };
    }
    try {
      await services.db.query('SELECT 1');
      return { status: 'ok', provider: config.AI_PROVIDER, reranker: config.RERANKER, database: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'degraded', provider: config.AI_PROVIDER, reranker: config.RERANKER, database: 'unavailable' });
    }
  });

  if (services !== undefined) {
    await registerApiRoutes(app, {
      store: services.store,
      provider: services.provider,
      maxUploadBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
      defaultTopK: config.ANSWER_TOP_K,
      reranker: config.RERANKER === 'lexical' ? new LexicalReranker() : undefined,
      rerankCandidates: config.RERANK_CANDIDATES,
    });
  }

  return app;
}
