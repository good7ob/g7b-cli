/**
 * The 3-second budget of one hook run (arc-0008 §8.5): t0 = process start, every request shares one AbortController
 * that fires at t0 + 2800 ms, and each request's axios timeout is what is left (by-no at most 1200 ms).
 */

export const HOOK_DEADLINE_MS = 2800;
export const BY_NO_CAP_MS = 1200;

export interface Budget {
  signal: AbortSignal;
  /** Whole milliseconds: child_process refuses a fractional timeout, and t0 comes from the uptime. */
  remainingMs(): number;
  /** The remaining time, capped (a request gets no more than `capMs`). */
  timeoutFor(capMs?: number): number;
  elapsedMs(): number;
  dispose(): void;
}

/** When this process started, from its uptime, so module loading counts against the budget too. */
export function processStartMs(now: number = Date.now(), uptimeSec: number = process.uptime()): number {
  return now - uptimeSec * 1000;
}

export function createBudget(o: { t0Ms?: number; deadlineMs?: number; now?: () => number } = {}): Budget {
  const now = o.now ?? Date.now;
  const t0 = o.t0Ms ?? now();
  const deadlineAt = t0 + (o.deadlineMs ?? HOOK_DEADLINE_MS);
  const controller = new AbortController();
  const remainingMs = () => Math.max(0, Math.floor(deadlineAt - now()));
  const timer = setTimeout(() => controller.abort(), remainingMs());
  timer.unref?.();
  return {
    signal: controller.signal,
    remainingMs,
    timeoutFor: (capMs?: number) => (capMs != null ? Math.min(capMs, remainingMs()) : remainingMs()),
    elapsedMs: () => Math.max(0, now() - t0),
    dispose: () => clearTimeout(timer),
  };
}
