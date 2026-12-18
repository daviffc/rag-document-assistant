import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';

export interface AppOptions {
  config: Config;
}

/**
 * Builds the Fastify application without starting it, so tests can use `app.inject()`
 * and never open a real port.
 */
export function buildApp({ config }: AppOptions): FastifyInstance {
  const app = Fastify({
    logger: config.LOG_LEVEL === 'silent' ? false : { level: config.LOG_LEVEL },
  });

  app.get('/health', async () => ({
    status: 'ok',
    provider: config.AI_PROVIDER,
  }));

  return app;
}
