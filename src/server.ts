import { createAiProvider } from './ai/index.ts';
import { buildApp } from './app.ts';
import { ConfigError, loadConfig } from './config.ts';
import { createPgClient } from './db/client.ts';
import { DocumentStore, prepareDatabase } from './documents/index.ts';

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.DATABASE_URL === undefined) {
    throw new ConfigError(['DATABASE_URL: required to start the API (PostgreSQL with the pgvector extension)']);
  }
  if (config.API_KEYS === undefined) {
    throw new ConfigError([
      'API_KEYS: required to start the API (comma-separated). Generate one with: ' +
        `node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"`,
    ]);
  }

  const db = createPgClient({ connectionString: config.DATABASE_URL });
  const provider = createAiProvider(config);
  await prepareDatabase(db, provider);

  const app = await buildApp({ config, services: { db, store: new DocumentStore(db, { efSearch: config.VECTOR_EF_SEARCH }), provider } });
  app.addHook('onClose', async () => db.close());

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      app.log.info({ signal }, 'shutting down');
      void app.close().then(() => process.exit(0));
    });
  }

  await app.listen({ port: config.PORT, host: config.HOST });
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
});
