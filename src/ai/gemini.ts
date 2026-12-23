import { z } from 'zod';
import { ANSWER_SYSTEM_PROMPT, buildAnswerPrompt } from '../answer/prompt.ts';
import { AiProviderError, type AiProvider, type AnswerDraft, type AnswerRequest, type EmbeddingTask } from './types.ts';
import { normalize } from './vector.ts';

export interface GeminiProviderOptions {
  apiKey: string;
  embeddingModel?: string;
  generationModel?: string;
  /** Length requested from the embedding model (Matryoshka truncation). Default 768. */
  embeddingDimensions?: number;
  /** Per-attempt timeout. Default 30 s. */
  timeoutMs?: number;
  /** Extra attempts after the first one, for 429, 5xx, timeouts and network errors. Default 3. */
  maxRetries?: number;
  baseUrl?: string;
  /** Injected in tests so no real request is ever made. */
  fetch?: typeof fetch;
  /** Injected in tests to skip real waiting between retries. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected in tests to make backoff jitter deterministic. Returns a number in [0, 1). */
  random?: () => number;
}

export interface JsonGenerationRequest {
  systemPrompt: string;
  userPrompt: string;
  /** Gemini `responseSchema` (OpenAPI subset). */
  responseSchema: Record<string, unknown>;
}

const DEFAULTS = {
  embeddingModel: 'gemini-embedding-001',
  generationModel: 'gemini-2.5-flash',
  embeddingDimensions: 768,
  timeoutMs: 30_000,
  maxRetries: 3,
  baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
} as const;

/** batchEmbedContents accepts at most 100 texts per request. */
const EMBED_BATCH_SIZE = 100;
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 30_000;

const EmbedResponseSchema = z.object({
  embeddings: z.array(z.object({ values: z.array(z.number()) })),
});

const GenerateResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({ parts: z.array(z.object({ text: z.string().optional() })).optional() }).optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
});

const AnswerDraftSchema = z.object({
  status: z.enum(['answered', 'refused']),
  answer: z.string(),
  citations: z.array(z.string()),
});

/** JSON schema in the OpenAPI subset accepted by Gemini's `responseSchema`. */
const ANSWER_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    status: { type: 'STRING', enum: ['answered', 'refused'] },
    answer: { type: 'STRING' },
    citations: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['status', 'answer', 'citations'],
  propertyOrdering: ['status', 'answer', 'citations'],
};

/**
 * Gemini through its REST API with plain `fetch` (no SDK), so every request and retry is visible
 * in this file. The API key travels in the `x-goog-api-key` header, never in the URL, so it does
 * not end up in proxy or access logs.
 */
export class GeminiAiProvider implements AiProvider {
  readonly name: string;
  readonly embeddingDimensions: number;
  private readonly apiKey: string;
  private readonly embeddingModel: string;
  private readonly generationModel: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  constructor(options: GeminiProviderOptions) {
    if (options.apiKey.trim() === '') throw new Error('Gemini API key is empty');
    this.apiKey = options.apiKey;
    this.embeddingModel = options.embeddingModel ?? DEFAULTS.embeddingModel;
    this.generationModel = options.generationModel ?? DEFAULTS.generationModel;
    this.embeddingDimensions = options.embeddingDimensions ?? DEFAULTS.embeddingDimensions;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.timeoutMs;
    this.maxRetries = options.maxRetries ?? DEFAULTS.maxRetries;
    this.baseUrl = (options.baseUrl ?? DEFAULTS.baseUrl).replace(/\/+$/, '');
    this.fetchImpl = options.fetch ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
    this.name = `gemini:${this.embeddingModel}:${this.embeddingDimensions}`;
  }

  async embed(texts: readonly string[], task: EmbeddingTask): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
      const batch = texts.slice(start, start + EMBED_BATCH_SIZE);
      const body = {
        requests: batch.map((text) => ({
          model: `models/${this.embeddingModel}`,
          content: { parts: [{ text }] },
          taskType: task === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
          outputDimensionality: this.embeddingDimensions,
        })),
      };
      const json = await this.post(`models/${this.embeddingModel}:batchEmbedContents`, body);
      const parsed = EmbedResponseSchema.safeParse(json);
      if (!parsed.success || parsed.data.embeddings.length !== batch.length) {
        throw new AiProviderError('gemini', 'unexpected batchEmbedContents response');
      }
      for (const { values } of parsed.data.embeddings) {
        if (values.length !== this.embeddingDimensions) {
          throw new AiProviderError('gemini', `expected ${this.embeddingDimensions} dimensions, got ${values.length}`);
        }
        // Truncated Gemini embeddings are not unit length; normalize so cosine == dot product.
        vectors.push(normalize(values));
      }
    }
    return vectors;
  }

  async draftAnswer(request: AnswerRequest): Promise<AnswerDraft> {
    const draft = await this.generateJson({
      systemPrompt: ANSWER_SYSTEM_PROMPT,
      userPrompt: buildAnswerPrompt(request),
      responseSchema: ANSWER_RESPONSE_SCHEMA,
    });
    const result = AnswerDraftSchema.safeParse(draft);
    if (!result.success) throw new AiProviderError('gemini', 'answer does not match the expected shape');
    return result.data;
  }

  /**
   * One generateContent call at temperature 0 with a JSON response schema. Returns the parsed JSON;
   * callers validate its shape with their own Zod schema. Used for answers and by the eval's judge.
   */
  async generateJson({ systemPrompt, userPrompt, responseSchema }: JsonGenerationRequest): Promise<unknown> {
    const body = {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema,
      },
    };
    const json = await this.post(`models/${this.generationModel}:generateContent`, body);
    const parsed = GenerateResponseSchema.safeParse(json);
    if (!parsed.success) throw new AiProviderError('gemini', 'unexpected generateContent response');

    const blockReason = parsed.data.promptFeedback?.blockReason;
    if (blockReason !== undefined) throw new AiProviderError('gemini', `prompt blocked (${blockReason})`);
    const candidate = parsed.data.candidates?.[0];
    const text = (candidate?.content?.parts ?? []).map((part) => part.text ?? '').join('');
    if (text.trim() === '') {
      throw new AiProviderError('gemini', `empty answer (finishReason ${candidate?.finishReason ?? 'unknown'})`);
    }

    try {
      return JSON.parse(text);
    } catch (error) {
      throw new AiProviderError('gemini', 'answer is not valid JSON', { cause: error });
    }
  }

  /** POSTs JSON with a per-attempt timeout, retrying transient failures with exponential backoff. */
  private async post(path: string, body: unknown): Promise<unknown> {
    let lastError: AiProviderError | undefined;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) await this.sleep(this.backoffMs(attempt, lastError));

      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': this.apiKey },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (error) {
        const timedOut = error instanceof Error && error.name === 'TimeoutError';
        lastError = new AiProviderError('gemini', timedOut ? `timed out after ${this.timeoutMs} ms` : 'network error', {
          retryable: true,
          cause: error,
        });
        continue;
      }

      if (response.ok) return response.json();

      const detail = (await response.text().catch(() => '')).slice(0, 300);
      lastError = new AiProviderError('gemini', `HTTP ${response.status}${detail ? `: ${detail}` : ''}`, {
        status: response.status,
        retryable: RETRYABLE_STATUS.has(response.status),
      });
      retryAfter.set(lastError, parseRetryAfter(response.headers.get('retry-after')));
      if (!lastError.retryable) throw lastError;
    }
    throw lastError ?? new AiProviderError('gemini', 'request failed');
  }

  /** Full jitter: a random wait between 0 and 500 ms * 2^(attempt-1), unless the server said when. */
  private backoffMs(attempt: number, error: AiProviderError | undefined): number {
    const serverWait = error === undefined ? undefined : retryAfter.get(error);
    if (serverWait !== undefined) return Math.min(serverWait, MAX_BACKOFF_MS);
    const ceiling = Math.min(BASE_BACKOFF_MS * 2 ** (attempt - 1), MAX_BACKOFF_MS);
    return Math.floor(this.random() * ceiling);
  }
}

/** Retry-After hints kept beside the error without adding a field to the public error type. */
const retryAfter = new WeakMap<AiProviderError, number | undefined>();

/** Retry-After is either a number of seconds or an HTTP date. Returns milliseconds. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | undefined {
  if (value === null || value.trim() === '') return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - now);
}
