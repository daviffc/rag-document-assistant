import { createHash, timingSafeEqual } from 'node:crypto';
import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /**
     * Short, non-secret id of the API key that authenticated the request (first 12 hex chars of its
     * SHA-256). Safe to log and used as the rate-limit bucket. Undefined on public routes.
     */
    apiKeyId?: string;
  }
}

export interface AuthOptions {
  /** Accepted API keys. Several keys allow rotation: add the new key, move clients, remove the old one. */
  apiKeys: readonly string[];
  /** Requests per minute allowed for each API key. */
  rateLimitPerMinute: number;
  /** Routes served without a key (health checks, metrics scraping). */
  publicPaths: readonly string[];
}

export interface KnownKey {
  digest: Buffer;
  id: string;
}

/**
 * API-key authentication and per-key rate limiting for every route except `publicPaths`.
 *
 * Must be called before the protected routes are registered: `@fastify/rate-limit` attaches its hook
 * to each route as the route is added.
 *
 * Order of checks for a protected route (both run in `onRequest`, before the body is read):
 * 1. the key is read from `Authorization: Bearer <key>` or `X-API-Key: <key>`; missing or unknown
 *    keys get 401 without touching the body, the database or the AI provider;
 * 2. the request counts against that key's bucket; past the limit it gets 429 with `Retry-After`.
 */
export async function registerAuth(app: FastifyInstance, options: AuthOptions): Promise<void> {
  const keys = options.apiKeys.map(toKnownKey);
  const publicPaths = new Set(options.publicPaths);
  const isPublic = (request: FastifyRequest): boolean => publicPaths.has(request.routeOptions.url ?? '');

  app.addHook('onRequest', async (request, reply) => {
    if (isPublic(request)) return;
    const presented = readPresentedKey(request);
    if (presented === undefined) {
      return unauthorized(reply, 'missing_api_key', 'Send an API key in "Authorization: Bearer <key>" or "X-API-Key".');
    }
    const match = findKey(keys, presented);
    if (match === undefined) {
      request.log.warn('rejected request with an unknown API key');
      return unauthorized(reply, 'invalid_api_key', 'The API key is not valid.');
    }
    request.apiKeyId = match.id;
    // Every later log line of this request says which key made it.
    // Fastify logs "request completed" through reply.log, so both get the same child logger.
    request.log = request.log.child({ apiKeyId: match.id });
    reply.log = request.log;
  });

  await app.register(rateLimit, {
    global: true,
    hook: 'onRequest',
    max: options.rateLimitPerMinute,
    timeWindow: 60_000,
    // Runs after the auth hook above, so every request that reaches it has a valid key.
    keyGenerator: (request) => request.apiKeyId ?? `ip:${request.ip}`,
    allowList: (request) => isPublic(request),
    errorResponseBuilder: (_request, context) =>
      Object.assign(new Error(`Rate limit of ${context.max} requests per minute exceeded, retry in ${context.after}.`), {
        statusCode: 429,
        code: 'rate_limited',
      }),
  });
}

/** Short id that identifies a key in logs without revealing it. */
export function apiKeyId(key: string): string {
  return sha256(key).toString('hex').slice(0, 12);
}

/**
 * Compares SHA-256 digests with `timingSafeEqual`, so the response time does not reveal how many
 * leading characters of a guess were right. Hashing first also gives both sides the same length,
 * which `timingSafeEqual` requires. Every known key is checked, even after a match.
 */
export function findKey(keys: readonly KnownKey[], presented: string): KnownKey | undefined {
  const digest = sha256(presented);
  let match: KnownKey | undefined;
  for (const key of keys) {
    if (timingSafeEqual(key.digest, digest)) match = key;
  }
  return match;
}

export function toKnownKey(key: string): KnownKey {
  return { digest: sha256(key), id: apiKeyId(key) };
}

/** The token of an `Authorization: Bearer <token>` header, or undefined for any other value. */
export function readBearerToken(authorization: string | undefined): string | undefined {
  if (authorization === undefined) return undefined;
  const [scheme, value] = authorization.split(' ', 2);
  if (scheme?.toLowerCase() === 'bearer' && value !== undefined && value.trim() !== '') return value.trim();
  return undefined;
}

function readPresentedKey(request: FastifyRequest): string | undefined {
  const bearer = readBearerToken(request.headers.authorization);
  if (bearer !== undefined) return bearer;
  const header = request.headers['x-api-key'];
  if (typeof header === 'string' && header.trim() !== '') return header.trim();
  return undefined;
}

function unauthorized(reply: FastifyReply, error: string, message: string): FastifyReply {
  return reply.code(401).header('www-authenticate', 'Bearer').send({ error, message });
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}
