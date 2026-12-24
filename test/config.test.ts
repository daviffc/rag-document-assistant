import { describe, expect, it } from 'vitest';
import { createAiProvider, GeminiAiProvider } from '../src/ai/index.ts';
import { ConfigError, loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  it('applies defaults for an empty environment', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({ PORT: 3000, HOST: '0.0.0.0', LOG_LEVEL: 'info', AI_PROVIDER: 'fake' });
    expect(config.DATABASE_URL).toBeUndefined();
  });

  it('defaults to no reranker and validates the reranker settings', () => {
    expect(loadConfig({})).toMatchObject({ RERANKER: 'none', RERANK_CANDIDATES: 20 });
    expect(loadConfig({ RERANKER: 'lexical', RERANK_CANDIDATES: '50' })).toMatchObject({ RERANKER: 'lexical', RERANK_CANDIDATES: 50 });
    expect(() => loadConfig({ RERANKER: 'cohere' })).toThrow(ConfigError);
    expect(() => loadConfig({ RERANK_CANDIDATES: '0' })).toThrow(ConfigError);
  });

  it('defaults VECTOR_EF_SEARCH to 100 and keeps it within pgvector limits', () => {
    expect(loadConfig({}).VECTOR_EF_SEARCH).toBe(100);
    expect(loadConfig({ VECTOR_EF_SEARCH: '200' }).VECTOR_EF_SEARCH).toBe(200);
    expect(() => loadConfig({ VECTOR_EF_SEARCH: '0' })).toThrow(ConfigError);
    expect(() => loadConfig({ VECTOR_EF_SEARCH: '1001' })).toThrow(ConfigError);
  });

  it('treats an empty METRICS_TOKEN as unset and rejects a short one', () => {
    expect(loadConfig({}).METRICS_TOKEN).toBeUndefined();
    expect(loadConfig({ METRICS_TOKEN: '  ' }).METRICS_TOKEN).toBeUndefined();
    expect(loadConfig({ METRICS_TOKEN: 'metrics-token-0123456789abcdef' }).METRICS_TOKEN).toBe('metrics-token-0123456789abcdef');
    expect(() => loadConfig({ METRICS_TOKEN: 'short' })).toThrow(ConfigError);
  });

  it('coerces the port from a string', () => {
    expect(loadConfig({ PORT: '8080' }).PORT).toBe(8080);
  });

  it('treats an empty GEMINI_API_KEY as missing', () => {
    expect(loadConfig({ GEMINI_API_KEY: '' }).GEMINI_API_KEY).toBeUndefined();
  });

  it('requires GEMINI_API_KEY when the Gemini provider is selected', () => {
    expect(() => loadConfig({ AI_PROVIDER: 'gemini' })).toThrow(ConfigError);
    expect(() => loadConfig({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key' })).not.toThrow();
  });

  it('lists every invalid variable in the error', () => {
    try {
      loadConfig({ PORT: 'abc', AI_PROVIDER: 'openai' });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const { issues } = error as ConfigError;
      expect(issues.some((issue) => issue.startsWith('PORT'))).toBe(true);
      expect(issues.some((issue) => issue.startsWith('AI_PROVIDER'))).toBe(true);
    }
  });
});

describe('createAiProvider', () => {
  it('builds the provider named by AI_PROVIDER', () => {
    expect(createAiProvider(loadConfig({})).name).toBe('fake-hash-256');
    const gemini = createAiProvider(loadConfig({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: 'test-key' }));
    expect(gemini).toBeInstanceOf(GeminiAiProvider);
    expect(gemini.embeddingDimensions).toBe(768);
  });

  it('defaults the Gemini models and the AI timeout', () => {
    expect(loadConfig({})).toMatchObject({
      GEMINI_EMBEDDING_MODEL: 'gemini-embedding-001',
      GEMINI_GENERATION_MODEL: 'gemini-2.5-flash',
      AI_TIMEOUT_MS: 30_000,
    });
    expect(() => loadConfig({ AI_TIMEOUT_MS: '10' })).toThrow(ConfigError);
  });
});
