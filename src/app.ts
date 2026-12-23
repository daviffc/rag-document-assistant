import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import type { SqlClient } from './db/client.ts';
import { registerAuth } from './http/auth.ts';
import { registerApiRoutes, type ApiServices } from './http/routes.ts';
import { LexicalReranker } from './retrieval/rerank.ts';

/** Served without an API key, for load balancers and orchestrators. */
export const PUBLIC_PATHS = ['/health'];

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
    // Without API_KEYS the routes stay open: only tests build the app that way, because
    // src/server.ts refuses to start without keys.
    if (config.API_KEYS !== undefined) {
      await registerAuth(app, {
        apiKeys: config.API_KEYS,
        rateLimitPerMinute: config.RATE_LIMIT_PER_MINUTE,
        publicPaths: PUBLIC_PATHS,
      });
    }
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
