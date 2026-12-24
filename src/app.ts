import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { Config } from './config.ts';
import type { SqlClient } from './db/client.ts';
import { findKey, readBearerToken, registerAuth, toKnownKey } from './http/auth.ts';
import { registerApiRoutes, type ApiServices } from './http/routes.ts';
import { instrumentProvider, Metrics } from './observability/metrics.ts';
import { REQUEST_ID_HEADER, resolveRequestId } from './observability/request-id.ts';
import { LexicalReranker } from './retrieval/rerank.ts';

/**
 * Served without an API key: health checks for load balancers and orchestrators, and metrics for
 * Prometheus. `/metrics` is open unless `METRICS_TOKEN` is set; without a token, expose it only on
 * the internal network (see the README and docs/deploy.md).
 */
export const PUBLIC_PATHS = ['/health', '/health/live', '/health/ready', '/metrics'];

export interface AppOptions {
  config: Config;
  /**
   * Store and AI provider for the document and question endpoints. Without them only the health
   * and metrics routes are served, which keeps the app testable without a database.
   */
  services?: ApiServices & { db: SqlClient };
  /** Metrics registry; a fresh one by default. Tests pass their own to read the values back. */
  metrics?: Metrics;
  /** Where JSON log lines go; stdout by default. Tests pass a stream to read them back. */
  logStream?: { write(line: string): void };
}

/**
 * Builds the Fastify application without starting it, so tests can use `app.inject()`
 * and never open a real port.
 */
export async function buildApp({ config, services, metrics = new Metrics(), logStream }: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({
    // pino writes one JSON object per line; Fastify adds `reqId` to every line logged for a request.
    logger:
      config.LOG_LEVEL === 'silent'
        ? false
        : { level: config.LOG_LEVEL, ...(logStream === undefined ? {} : { stream: logStream }) },
    bodyLimit: 1024 * 1024,
    genReqId: (request) => resolveRequestId(request.headers[REQUEST_ID_HEADER]),
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id);
  });

  app.addHook('onResponse', async (request, reply) => {
    metrics.httpRequestDuration.observe(
      {
        method: request.method,
        // The route pattern keeps the label set small; requests that matched no route share one value.
        route: request.routeOptions.url ?? 'unmatched',
        status_code: String(reply.statusCode),
      },
      reply.elapsedTime / 1000,
    );
  });

  const serviceInfo = { provider: config.AI_PROVIDER, reranker: config.RERANKER };

  /** Liveness: the process is up and serving. Never checks dependencies, so a database outage does not restart it. */
  app.get('/health/live', async () => ({ status: 'ok' }));

  /** Readiness: the API can do its job, which needs the database. `/health` is kept as an alias. */
  const readiness = async (_request: unknown, reply: FastifyReply) => {
    if (services === undefined) return { status: 'ok', ...serviceInfo, database: 'not_configured' };
    try {
      await services.db.query('SELECT 1');
      return { status: 'ok', ...serviceInfo, database: 'ok' };
    } catch {
      return reply.code(503).send({ status: 'degraded', ...serviceInfo, database: 'unavailable' });
    }
  };
  app.get('/health/ready', readiness);
  app.get('/health', readiness);

  // A separate token, not an API key: Prometheus gets read access to metrics and nothing else.
  const metricsToken = config.METRICS_TOKEN === undefined ? undefined : [toKnownKey(config.METRICS_TOKEN)];
  app.get('/metrics', async (request, reply) => {
    if (metricsToken !== undefined) {
      const presented = readBearerToken(request.headers.authorization);
      if (presented === undefined || findKey(metricsToken, presented) === undefined) {
        return reply
          .code(401)
          .header('www-authenticate', 'Bearer')
          .send({ error: 'invalid_metrics_token', message: 'Send the metrics token in "Authorization: Bearer <token>".' });
      }
    }
    return reply.type(metrics.contentType).send(await metrics.render());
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
      provider: instrumentProvider(services.provider, metrics),
      maxUploadBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
      defaultTopK: config.ANSWER_TOP_K,
      reranker: config.RERANKER === 'lexical' ? new LexicalReranker() : undefined,
      rerankCandidates: config.RERANK_CANDIDATES,
      metrics,
    });
  }

  return app;
}
