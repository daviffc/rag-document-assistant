/**
 * Smoke test for a running API (the Docker image in CI, or any deployment):
 *
 *   BASE_URL=http://localhost:3000 API_KEY=<key> node scripts/smoke.ts
 *
 * It checks the public health routes, that a request without a key is refused, uploads one
 * fictitious manual, asks one question the manual answers and one it does not, and reads /metrics.
 * Every check prints one line; the first failure exits with code 1. Uploading the same file twice is
 * fine (the API answers 200 with "duplicate": true), so the script can run against a warm database.
 * The expected answers assume AI_PROVIDER=fake, the deterministic provider used in CI.
 * Set METRICS_TOKEN when the deployment protects /metrics with one (see docs/deploy.md).
 */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const baseUrl = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const apiKey = process.env.API_KEY ?? '';
const metricsToken = process.env.METRICS_TOKEN ?? '';
const manualPath = new URL('../data/corpus/ventura-vx30-compressor.pdf', import.meta.url);

class SmokeFailure extends Error {}

function check(condition: boolean, description: string, detail: unknown): void {
  if (!condition) {
    throw new SmokeFailure(`${description}: ${JSON.stringify(detail)}`);
  }
  console.log(`ok   ${description}`);
}

async function call(path: string, init: RequestInit = {}, withKey = true): Promise<{ status: number; body: unknown; text: string }> {
  const headers = new Headers(init.headers);
  if (withKey) {
    headers.set('authorization', `Bearer ${apiKey}`);
  }
  const response = await fetch(`${baseUrl}${path}`, { ...init, headers, signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  let body: unknown = undefined;
  try {
    body = JSON.parse(text);
  } catch {
    // Not JSON (for example /metrics); callers use `text`.
  }
  return { status: response.status, body, text };
}

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

function ask(question: string): Promise<{ status: number; body: unknown; text: string }> {
  return call('/questions', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question, k: 3 }),
  });
}

async function main(): Promise<void> {
  if (apiKey === '') {
    throw new SmokeFailure('API_KEY is not set');
  }

  const live = await call('/health/live', {}, false);
  check(live.status === 200, 'GET /health/live answers 200 without a key', live);

  const ready = await call('/health/ready', {}, false);
  check(ready.status === 200, 'GET /health/ready answers 200 (database reachable)', ready);

  const anonymous = await call('/documents', {}, false);
  check(anonymous.status === 401, 'GET /documents without a key answers 401', anonymous);

  const form = new FormData();
  const pdf = await readFile(manualPath);
  form.append('file', new Blob([pdf], { type: 'application/pdf' }), basename(manualPath.pathname));
  const upload = await call('/documents', { method: 'POST', body: form });
  check(
    (upload.status === 201 || upload.status === 200) && Number(field(upload.body, 'chunkCount')) > 0,
    'POST /documents indexes the fictitious compressor manual',
    upload.body,
  );

  const answered = await ask('Quando trocar o óleo lubrificante?');
  const citations = field(answered.body, 'citations');
  check(
    answered.status === 200 &&
      field(answered.body, 'status') === 'answered' &&
      Array.isArray(citations) &&
      citations.some((citation) => field(citation, 'document') === 'ventura-vx30-compressor.pdf'),
    'POST /questions answers from the manual and cites it',
    answered.body,
  );

  const refused = await ask('Qual é a capital da Austrália?');
  check(
    refused.status === 200 && field(refused.body, 'status') === 'refused',
    'POST /questions refuses a question the documents do not cover',
    refused.body,
  );

  const metricsHeaders: Record<string, string> = metricsToken === '' ? {} : { authorization: `Bearer ${metricsToken}` };
  const metrics = await call('/metrics', { headers: metricsHeaders }, false);
  check(
    metrics.status === 200 && metrics.text.includes('rag_answers_total{status="answered"'),
    'GET /metrics exposes rag_answers_total',
    metrics.status,
  );

  console.log('smoke test passed');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // In GitHub Actions the failure also shows up as an annotation on the check run.
  console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error title=Smoke test::${message}` : `FAIL ${message}`);
  process.exit(1);
});
