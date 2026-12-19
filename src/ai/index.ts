import type { Config } from '../config.ts';
import { FakeAiProvider } from './fake.ts';
import { GeminiAiProvider } from './gemini.ts';
import type { AiProvider } from './types.ts';

export * from './fake.ts';
export * from './gemini.ts';
export * from './types.ts';
export * from './vector.ts';

/** Picks the provider named by AI_PROVIDER. The config schema already guarantees a Gemini key. */
export function createAiProvider(config: Config): AiProvider {
  switch (config.AI_PROVIDER) {
    case 'fake':
      return new FakeAiProvider();
    case 'gemini':
      return new GeminiAiProvider({
        apiKey: config.GEMINI_API_KEY!,
        embeddingModel: config.GEMINI_EMBEDDING_MODEL,
        generationModel: config.GEMINI_GENERATION_MODEL,
        timeoutMs: config.AI_TIMEOUT_MS,
      });
  }
}
