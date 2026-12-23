import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeAiProvider } from '../src/ai/fake.ts';
import { buildApp } from '../src/app.ts';
import { ConfigError, loadConfig } from '../src/config.ts';
import type { SqlClient } from '../src/db/client.ts';
import { DocumentStore, prepareDatabase } from '../src/documents/index.ts';
import { apiKeyId, findKey, toKnownKey } from '../src/http/auth.ts';
import { buildPdf } from './helpers/documents.ts';
import { createTestDatabase, multipartUpload } from './helpers/database.ts';

const KEY_A = 'test-key-a-0123456789abcdefghij';
const KEY_B = 'test-key-b-0123456789abcdefghij';

describe('API key authentication and rate limiting', () => {
  let db: SqlClient;
  let store: DocumentStore;
  let app: FastifyInstance;

  async function start(env: Record<string, string> = {}): Promise<void> {
    const provider = new FakeAiProvider();
    db = await createTestDatabase();
    await prepareDatabase(db, provider);
    store = new DocumentStore(db);
    app = await buildApp({
      config: loadConfig({ LOG_LEVEL: 'silent', API_KEYS: `${KEY_A}, ${KEY_B}`, ...env }),
      services: { db, store, provider },
    });
  }

  function bearer(key: string): Record<string, string> {
    return { authorization: `Bearer ${key}` };
  }

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  describe('authentication', () => {
    beforeEach(async () => {
      await start();
    });

    it('keeps /health public', async () => {
      const response = await app.inject({ method: 'GET', url: '/health' });
      expect(response.statusCode).toBe(200);
    });

    it('rejects a request without a key with 401 and a Bearer challenge', async () => {
      const response = await app.inject({ method: 'GET', url: '/documents' });
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
      expect(response.json()).toMatchObject({ error: 'missing_api_key' });
    });

    it('rejects an unknown key, a malformed Authorization header and an empty X-API-Key', async () => {
      const wrong = await app.inject({ method: 'GET', url: '/documents', headers: bearer('not-a-valid-key-0123456789abcd') });
      expect(wrong.statusCode).toBe(401);
      expect(wrong.json()).toMatchObject({ error: 'invalid_api_key' });

      const basic = await app.inject({ method: 'GET', url: '/documents', headers: { authorization: `Basic ${KEY_A}` } });
      expect(basic.json()).toMatchObject({ error: 'missing_api_key' });

      const empty = await app.inject({ method: 'GET', url: '/documents', headers: { 'x-api-key': '  ' } });
      expect(empty.json()).toMatchObject({ error: 'missing_api_key' });
    });

    it('accepts every configured key, as Bearer token or X-API-Key header', async () => {
      const viaBearer = await app.inject({ method: 'GET', url: '/documents', headers: bearer(KEY_A) });
      expect(viaBearer.statusCode).toBe(200);
      const viaHeader = await app.inject({ method: 'GET', url: '/documents', headers: { 'x-api-key': KEY_B } });
      expect(viaHeader.statusCode).toBe(200);
    });

    it('does not index an upload sent without a valid key', async () => {
      const { payload, headers } = multipartUpload('manual.pdf', await buildPdf([['Fictitious manual.']]));
      const response = await app.inject({
        method: 'POST',
        url: '/documents',
        payload,
        headers: { ...headers, ...bearer('not-a-valid-key-0123456789abcd') },
      });
      expect(response.statusCode).toBe(401);
      expect(await store.list()).toEqual([]);
    });

    it('does not delete a document for a request without a key', async () => {
      const { payload, headers } = multipartUpload('manual.pdf', await buildPdf([['Fictitious manual for a delete test.']]));
      const created = await app.inject({ method: 'POST', url: '/documents', payload, headers: { ...headers, ...bearer(KEY_A) } });
      expect(created.statusCode).toBe(201);
      const { id } = created.json<{ id: string }>();

      const denied = await app.inject({ method: 'DELETE', url: `/documents/${id}` });
      expect(denied.statusCode).toBe(401);
      expect(await store.get(id)).toBeDefined();
    });

    it('rejects questions without a key before calling the provider', async () => {
      const response = await app.inject({ method: 'POST', url: '/questions', payload: { question: 'Anything?' } });
      expect(response.statusCode).toBe(401);
    });
  });

  describe('rate limiting', () => {
    beforeEach(async () => {
      await start({ RATE_LIMIT_PER_MINUTE: '3' });
    });

    it('answers 429 with Retry-After once a key passes its limit, without affecting other keys', async () => {
      for (let i = 0; i < 3; i += 1) {
        const ok = await app.inject({ method: 'GET', url: '/documents', headers: bearer(KEY_A) });
        expect(ok.statusCode).toBe(200);
      }
      const limited = await app.inject({ method: 'GET', url: '/documents', headers: bearer(KEY_A) });
      expect(limited.statusCode).toBe(429);
      expect(limited.json()).toMatchObject({ error: 'rate_limited' });
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);

      const otherKey = await app.inject({ method: 'GET', url: '/documents', headers: bearer(KEY_B) });
      expect(otherKey.statusCode).toBe(200);
    });

    it('does not count health checks or rejected keys against a key', async () => {
      for (let i = 0; i < 5; i += 1) {
        expect((await app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
        expect((await app.inject({ method: 'GET', url: '/documents' })).statusCode).toBe(401);
      }
      const response = await app.inject({ method: 'GET', url: '/documents', headers: bearer(KEY_A) });
      expect(response.statusCode).toBe(200);
      expect(response.headers['x-ratelimit-remaining']).toBe('2');
    });
  });
});

describe('API key helpers', () => {
  it('finds the matching key and never returns a key for a near miss', () => {
    const keys = [toKnownKey(KEY_A), toKnownKey(KEY_B)];
    expect(findKey(keys, KEY_B)?.id).toBe(apiKeyId(KEY_B));
    expect(findKey(keys, KEY_A.slice(0, -1))).toBeUndefined();
    expect(findKey(keys, `${KEY_A}x`)).toBeUndefined();
  });

  it('derives a short id that does not contain the key', () => {
    const id = apiKeyId(KEY_A);
    expect(id).toMatch(/^[0-9a-f]{12}$/);
    expect(KEY_A).not.toContain(id);
  });
});

describe('API key configuration', () => {
  it('parses a comma-separated list and ignores blanks', () => {
    expect(loadConfig({ API_KEYS: ` ${KEY_A} ,, ${KEY_B} ` }).API_KEYS).toEqual([KEY_A, KEY_B]);
    expect(loadConfig({ API_KEYS: ' , ' }).API_KEYS).toBeUndefined();
    expect(loadConfig({}).API_KEYS).toBeUndefined();
  });

  it('rejects keys shorter than 24 characters', () => {
    expect(() => loadConfig({ API_KEYS: 'changeme' })).toThrow(ConfigError);
  });

  it('defaults to 60 requests per minute and validates the limit', () => {
    expect(loadConfig({}).RATE_LIMIT_PER_MINUTE).toBe(60);
    expect(() => loadConfig({ RATE_LIMIT_PER_MINUTE: '0' })).toThrow(ConfigError);
  });
});
