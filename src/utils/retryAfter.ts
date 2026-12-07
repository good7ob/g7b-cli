/**
 * How long a 429 asks the client to wait: the `Retry-After` header (seconds), else the body's
 * `data.retryAfterSeconds` (the backend sends both, good7ob 生产任务 #15). Undefined when neither is usable.
 */

const positive = (v: unknown): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
};

export function retryAfterSeconds(response: { headers?: any; data?: any } | undefined): number | undefined {
  if (!response) return undefined;
  const header = response.headers?.['retry-after'] ?? response.headers?.['Retry-After'];
  return positive(header) ?? positive(response.data?.data?.retryAfterSeconds);
}

/** Puts the wait on an error built from an HTTP failure, so a caller can honour it. */
export function withRetryAfter<E extends Error>(err: E, response: Parameters<typeof retryAfterSeconds>[0]): E {
  const seconds = retryAfterSeconds(response);
  if (seconds !== undefined) (err as any).retryAfterSeconds = seconds;
  return err;
}
