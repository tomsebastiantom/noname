/**
 * How a retryable failure is retried, stated once (SRV-EX-06).
 *
 * Every producer used to spell its own `attempts` and `backoff`, and the workflow runner retried in a `while` loop with no delay at all — so the
 * answer to "how many times, how fast, and with what jitter" changed with the file you opened. A policy is a small value object: the numbers are
 * named, the projection onto a queue is mechanical, and a site that wants different behaviour has to say why in one place.
 */
export interface RetryPolicy {
  /** Total attempts, including the first. 1 means "do not retry". */
  attempts: number;
  backoff: "fixed" | "exponential";
  /** Base delay in milliseconds; exponential doubles from here. */
  delayMs: number;
  /** Fraction of the delay to randomise, so a fleet of retries does not synchronise. 0 disables it. */
  jitter: number;
}

/** The platform default: three attempts, exponential from a second, 20% jitter. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  attempts: 3,
  backoff: "exponential",
  delayMs: 1_000,
  jitter: 0.2,
};

/** Attempts for ingest-style work, which tolerates more retries because a lost event is a lost fact. */
export const PATIENT_RETRY_POLICY: RetryPolicy = {
  attempts: 5,
  backoff: "exponential",
  delayMs: 1_000,
  jitter: 0.2,
};

/** Attempts for work whose failure is probably permanent (an orchestrate call that already got an answer). */
export const SINGLE_ATTEMPT_POLICY: RetryPolicy = {
  attempts: 1,
  backoff: "fixed",
  delayMs: 0,
  jitter: 0,
};

/** The delay before attempt `attempt` (1-based), including jitter. */
export function retryDelayMs(policy: RetryPolicy, attempt: number): number {
  if (policy.attempts <= 1 || attempt <= 1) return 0;
  const base =
    policy.backoff === "exponential" ? policy.delayMs * 2 ** (attempt - 2) : policy.delayMs;
  if (policy.jitter <= 0) return base;
  // Symmetric jitter: +/- jitter fraction, never negative.
  const spread = base * policy.jitter;
  return Math.max(0, Math.round(base - spread + Math.random() * spread * 2));
}

/** BullMQ's own shape, so the projection is mechanical rather than re-stated per producer. */
export function toBullmqRetry(policy: RetryPolicy): {
  attempts: number;
  backoff: { type: "fixed" | "exponential"; delay: number };
} {
  return { attempts: policy.attempts, backoff: { type: policy.backoff, delay: policy.delayMs } };
}
