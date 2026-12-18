import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.ts';

describe('loadConfig', () => {
  it('applies defaults for an empty environment', () => {
    const config = loadConfig({});
    expect(config).toMatchObject({ PORT: 3000, HOST: '0.0.0.0', LOG_LEVEL: 'info', AI_PROVIDER: 'fake' });
    expect(config.DATABASE_URL).toBeUndefined();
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
