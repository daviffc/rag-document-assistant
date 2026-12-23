import { collectDefaultMetrics, Counter, Histogram, Registry } from 'prom-client';
import type { AiProvider, AnswerDraft, AnswerRequest, EmbeddingTask } from '../ai/types.ts';

/**
 * Prometheus metrics for the API, kept in their own registry instead of prom-client's global one so
 * every app instance (and every test) starts from zero.
 *
 * Label values are always bounded: the route pattern (`/documents/:id`), never the raw URL, and
 * fixed enums for statuses, so a client cannot create unbounded time series.
 */
export class Metrics {
  readonly registry = new Registry();

  readonly httpRequestDuration = new Histogram({
    name: 'http_request_duration_seconds',
    help: 'HTTP request duration, by method, route pattern and status code.',
    labelNames: ['method', 'route', 'status_code'] as const,
    buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30],
    registers: [this.registry],
  });

  readonly aiRequestDuration = new Histogram({
    name: 'rag_ai_request_duration_seconds',
    help: 'AI provider call duration (including the provider retries), by operation and outcome.',
    labelNames: ['provider', 'operation', 'outcome'] as const,
    buckets: [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60],
    registers: [this.registry],
  });

  readonly answers = new Counter({
    name: 'rag_answers_total',
    help: 'Questions answered or refused, by refusal reason ("none" when answered).',
    labelNames: ['status', 'reason'] as const,
    registers: [this.registry],
  });

  readonly documents = new Counter({
    name: 'rag_documents_uploaded_total',
    help: 'Accepted uploads, by format and whether the file was new or a duplicate.',
    labelNames: ['format', 'result'] as const,
    registers: [this.registry],
  });

  constructor(options: { processMetrics?: boolean } = {}) {
    // CPU, memory, event-loop lag and GC of this Node.js process.
    if (options.processMetrics ?? true) collectDefaultMetrics({ register: this.registry });
  }

  /** Text exposition format, served at `GET /metrics`. */
  async render(): Promise<string> {
    return this.registry.metrics();
  }

  get contentType(): string {
    return this.registry.contentType;
  }
}

/**
 * Wraps a provider so every call is timed, without the provider knowing about metrics (decorator
 * pattern). Name and dimensions are copied, so stored embeddings keep the same model id.
 */
export function instrumentProvider(provider: AiProvider, metrics: Metrics): AiProvider {
  async function timed<T>(operation: string, call: () => Promise<T>): Promise<T> {
    const stop = metrics.aiRequestDuration.startTimer({ provider: provider.name, operation });
    try {
      const result = await call();
      stop({ outcome: 'success' });
      return result;
    } catch (error) {
      stop({ outcome: 'error' });
      throw error;
    }
  }

  return {
    name: provider.name,
    embeddingDimensions: provider.embeddingDimensions,
    embed: (texts: readonly string[], task: EmbeddingTask): Promise<number[][]> =>
      timed(`embed_${task}`, () => provider.embed(texts, task)),
    draftAnswer: (request: AnswerRequest): Promise<AnswerDraft> => timed('draft_answer', () => provider.draftAnswer(request)),
  };
}
