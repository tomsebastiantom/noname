/**
 * Retry policy for collab writes that lost a Postgres lock race (L46).
 *
 * Two writers touch the same rows during a live session (the room's debounced snapshot and the
 * automerge-repo chunk store, plus any replica or rebuild window). Postgres resolves that with row
 * and unique-index locks, and a waiter that exceeds `lock_timeout` is answered with SQLSTATE
 * `55P03`; concurrent writers on different lock orders get `40P01` (deadlock detected) and
 * serializable retries get `40001`. All three mean "another writer was there — run it again", which
 * is exactly what a bounded backoff does. Everything else (`23505` unique violation, `42601`
 * syntax, a `ConflictError`, a network failure) is a real answer and must not be retried.
 *
 * The list is SQLSTATE, not driver text: Drizzle wraps the `postgres` error
 * (`DrizzleQueryError.cause`), so the code is found by walking the cause chain.
 */

/** SQLSTATEs a collab write may safely repeat. */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set([
  "55P03", // lock_not_available — lock_timeout / NOWAIT
  "40P01", // deadlock_detected
  "40001", // serialization_failure
]);

/** Depth bound: Drizzle wraps once, but a driver may nest `cause` further. */
const MAX_CAUSE_DEPTH = 6;

export type WriteRetryOptions = {
  /** Total attempts, including the first. Defaults to 4. */
  attempts?: number;
  /** Delay before attempt n+1. Defaults to 50/150/400 ms; the last value repeats if attempts is higher. */
  delaysMs?: readonly number[];
  /** Injected in tests so the backoff does not cost wall-clock time. */
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_ATTEMPTS = 4;
const DEFAULT_DELAYS_MS = [50, 150, 400] as const;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The first SQLSTATE found on the error or on its `cause` chain. */
export function sqlStateOf(cause: unknown): string | undefined {
  let current: unknown = cause;
  for (
    let depth = 0;
    current !== null && current !== undefined && depth < MAX_CAUSE_DEPTH;
    depth++
  ) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/** True when the failure is a lock race worth repeating rather than an answer. */
export function isRetryableWriteFailure(cause: unknown): boolean {
  const state = sqlStateOf(cause);
  return state !== undefined && RETRYABLE_SQLSTATES.has(state);
}

/**
 * Run `write`, repeating it on a lock race with bounded backoff.
 *
 * The final attempt's error is rethrown unchanged: the caller decides whether to swallow (the
 * automerge storage boundary) or keep the in-memory state authoritative (the room persist).
 */
export async function retryTransientWrite<T>(
  write: () => Promise<T>,
  options: WriteRetryOptions = {},
): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? DEFAULT_ATTEMPTS);
  const delays = options.delaysMs ?? DEFAULT_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (cause) {
      if (attempt >= attempts || !isRetryableWriteFailure(cause)) throw cause;
      const delay = delays[Math.min(attempt - 1, delays.length - 1)] ?? 0;
      if (delay > 0) await sleep(delay);
    }
  }
}
