import { randomUUID } from 'node:crypto';

/** Header that carries the correlation id in both directions. */
export const REQUEST_ID_HEADER = 'x-request-id';

/** Ids from a gateway or client are reused only if they are short and plain (no log injection). */
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

/**
 * Correlation id for one request: the caller's `X-Request-Id` when it is safe to log, otherwise a
 * new UUID. Fastify puts it in every log line of the request as `reqId`, and the API echoes it in
 * the response, so a client can quote it in a bug report and the matching logs are one search away.
 */
export function resolveRequestId(header: string | string[] | undefined): string {
  const value = Array.isArray(header) ? header[0] : header;
  return value !== undefined && SAFE_REQUEST_ID.test(value) ? value : randomUUID();
}
