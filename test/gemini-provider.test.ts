import { describe, expect, it } from 'vitest';
import { GeminiAiProvider, parseRetryAfter } from '../src/ai/gemini.ts';
import { AiProviderError } from '../src/ai/types.ts';

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

/** A fetch double that replays canned responses in order and records every request. */
function scriptedFetch(responses: (Response | Error)[]) {
  const calls: RecordedCall[] = [];
  const fetchDouble = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: init?.headers as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses.shift();
    if (next === undefined) throw new Error('unexpected extra request');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fetch: fetchDouble, calls };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function provider(responses: (Response | Error)[], extra: { maxRetries?: number } = {}) {
  const scripted = scriptedFetch(responses);
  const waits: number[] = [];
  const instance = new GeminiAiProvider({
    apiKey: 'test-key',
    embeddingDimensions: 3,
    fetch: scripted.fetch,
    sleep: async (ms) => {
      waits.push(ms);
    },
    random: () => 0.5,
    ...extra,
  });
  return { instance, calls: scripted.calls, waits };
}

const answerResponse = (draft: unknown) =>
  json({ candidates: [{ content: { parts: [{ text: JSON.stringify(draft) }] }, finishReason: 'STOP' }] });

describe('GeminiAiProvider.embed', () => {
  it('sends the key in a header, uses the task type and normalizes the vectors', async () => {
    const { instance, calls } = provider([json({ embeddings: [{ values: [3, 4, 0] }, { values: [0, 0, 2] }] })]);
    const vectors = await instance.embed(['a', 'b'], 'query');

    expect(vectors[0]![0]).toBeCloseTo(0.6);
    expect(vectors[0]![1]).toBeCloseTo(0.8);
    expect(vectors[1]).toEqual([0, 0, 1]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:batchEmbedContents',
    );
    expect(calls[0]!.url).not.toContain('test-key');
    expect(calls[0]!.headers['x-goog-api-key']).toBe('test-key');
    const requests = calls[0]!.body.requests as { taskType: string; outputDimensionality: number }[];
    expect(requests.map((request) => request.taskType)).toEqual(['RETRIEVAL_QUERY', 'RETRIEVAL_QUERY']);
    expect(requests[0]!.outputDimensionality).toBe(3);
  });

  it('splits more than 100 texts into several requests', async () => {
    const values = (count: number) => ({ embeddings: Array.from({ length: count }, () => ({ values: [1, 0, 0] })) });
    const { instance, calls } = provider([json(values(100)), json(values(30))]);
    const vectors = await instance.embed(Array.from({ length: 130 }, (_, i) => `text ${i}`), 'document');
    expect(vectors).toHaveLength(130);
    expect(calls.map((call) => (call.body.requests as unknown[]).length)).toEqual([100, 30]);
  });

  it('rejects vectors with the wrong number of dimensions', async () => {
    const { instance } = provider([json({ embeddings: [{ values: [1, 2] }] })]);
    await expect(instance.embed(['a'], 'document')).rejects.toThrow(/expected 3 dimensions/);
  });
});

describe('GeminiAiProvider.draftAnswer', () => {
  const request = { question: 'Qual a pressão?', passages: [{ id: 'S1', source: 'a.pdf, page 1, chunk 0', text: '10 bar' }] };

  it('asks for JSON at temperature 0 and parses the draft', async () => {
    const { instance, calls } = provider([answerResponse({ status: 'answered', answer: '10 bar.', citations: ['S1'] })]);
    const draft = await instance.draftAnswer(request);

    expect(draft).toEqual({ status: 'answered', answer: '10 bar.', citations: ['S1'] });
    expect(calls[0]!.url).toContain('/models/gemini-2.5-flash:generateContent');
    const config = calls[0]!.body.generationConfig as { temperature: number; responseMimeType: string };
    expect(config).toMatchObject({ temperature: 0, responseMimeType: 'application/json' });
    const prompt = JSON.stringify(calls[0]!.body.contents);
    expect(prompt).toContain('<passage id=\\"S1\\"');
    expect(prompt).toContain('Question: Qual a pressão?');
  });

  it('fails clearly on blocked prompts, empty output and malformed JSON', async () => {
    const blocked = provider([json({ promptFeedback: { blockReason: 'SAFETY' } })]);
    await expect(blocked.instance.draftAnswer(request)).rejects.toThrow(/prompt blocked \(SAFETY\)/);

    const empty = provider([json({ candidates: [{ finishReason: 'MAX_TOKENS' }] })]);
    await expect(empty.instance.draftAnswer(request)).rejects.toThrow(/empty answer \(finishReason MAX_TOKENS\)/);

    const notJson = provider([json({ candidates: [{ content: { parts: [{ text: 'sure!' }] } }] })]);
    await expect(notJson.instance.draftAnswer(request)).rejects.toThrow(/not valid JSON/);

    const wrongShape = provider([answerResponse({ status: 'maybe', answer: 'x', citations: [] })]);
    await expect(wrongShape.instance.draftAnswer(request)).rejects.toThrow(/expected shape/);
  });
});

describe('GeminiAiProvider retries', () => {
  const ok = () => json({ embeddings: [{ values: [1, 0, 0] }] });

  it('retries 429 and 5xx with jittered exponential backoff', async () => {
    const { instance, calls, waits } = provider([json({}, 503), json({}, 500), ok()]);
    await instance.embed(['a'], 'document');
    expect(calls).toHaveLength(3);
    // random() = 0.5 -> half of 500 ms, then half of 1000 ms.
    expect(waits).toEqual([250, 500]);
  });

  it('honors Retry-After on 429', async () => {
    const { instance, waits } = provider([json({}, 429, { 'retry-after': '2' }), ok()]);
    await instance.embed(['a'], 'document');
    expect(waits).toEqual([2000]);
  });

  it('retries network errors and timeouts', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const { instance, calls } = provider([new TypeError('fetch failed'), timeout, ok()]);
    await instance.embed(['a'], 'document');
    expect(calls).toHaveLength(3);
  });

  it('does not retry client errors such as 400 or 403', async () => {
    const { instance, calls } = provider([json({ error: { message: 'API key not valid' } }, 400)]);
    const error = await instance.embed(['a'], 'document').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AiProviderError);
    expect(error).toMatchObject({ status: 400, retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('gives up after maxRetries and reports the last failure', async () => {
    const { instance, calls } = provider([json({}, 503), json({}, 503)], { maxRetries: 1 });
    await expect(instance.embed(['a'], 'document')).rejects.toMatchObject({ status: 503, retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('rejects an empty API key', () => {
    expect(() => new GeminiAiProvider({ apiKey: ' ' })).toThrow(/empty/);
  });
});

describe('parseRetryAfter', () => {
  it('accepts seconds and HTTP dates', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('Thu, 01 Jan 2026 00:00:00 GMT'))).toBe(10_000);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
  });
});
