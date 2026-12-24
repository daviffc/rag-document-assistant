import { z } from 'zod';

/**
 * Runtime configuration, read once from environment variables and validated with Zod
 * so that a typo in the environment fails fast at startup instead of at the first request.
 */
/** 24 random bytes in base64url are 32 characters; anything shorter is probably a placeholder. */
export const MIN_API_KEY_LENGTH = 24;

const ConfigSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    HOST: z.string().min(1).default('0.0.0.0'),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    DATABASE_URL: z.string().url().optional(),
    AI_PROVIDER: z.enum(['fake', 'gemini']).default('fake'),
    GEMINI_API_KEY: z
      .string()
      .optional()
      .transform((value) => (value === '' ? undefined : value)),
    GEMINI_EMBEDDING_MODEL: z.string().min(1).default('gemini-embedding-001'),
    GEMINI_GENERATION_MODEL: z.string().min(1).default('gemini-2.5-flash'),
    AI_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(100).default(20),
    ANSWER_TOP_K: z.coerce.number().int().min(1).max(20).default(5),
    RERANKER: z.enum(['none', 'lexical']).default('none'),
    RERANK_CANDIDATES: z.coerce.number().int().min(1).max(100).default(20),
    /** HNSW search breadth (`hnsw.ef_search`); 100 was chosen from the vector search benchmark. */
    VECTOR_EF_SEARCH: z.coerce.number().int().min(1).max(1_000).default(100),
    API_KEYS: z
      .string()
      .optional()
      .transform((value) => {
        const keys = (value ?? '').split(',').map((key) => key.trim()).filter((key) => key !== '');
        return keys.length === 0 ? undefined : keys;
      })
      .pipe(
        z
          .array(z.string().min(MIN_API_KEY_LENGTH, `each API key needs at least ${MIN_API_KEY_LENGTH} characters`))
          .optional(),
      ),
    RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(60),
    /**
     * When set, `GET /metrics` needs `Authorization: Bearer <METRICS_TOKEN>`. Leave it unset only when
     * the port is reachable from the internal network alone (as in docker-compose.yml); set it on any
     * deployment with a public URL.
     */
    METRICS_TOKEN: z
      .string()
      .optional()
      .transform((value) => (value === undefined || value.trim() === '' ? undefined : value.trim()))
      .pipe(z.string().min(MIN_API_KEY_LENGTH, `METRICS_TOKEN needs at least ${MIN_API_KEY_LENGTH} characters`).optional()),
  })
  .refine((config) => config.AI_PROVIDER !== 'gemini' || config.GEMINI_API_KEY !== undefined, {
    message: 'GEMINI_API_KEY is required when AI_PROVIDER=gemini',
    path: ['GEMINI_API_KEY'],
  });

export type Config = z.infer<typeof ConfigSchema>;

export class ConfigError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid configuration:\n  - ${issues.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError(
      result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  return result.data;
}
