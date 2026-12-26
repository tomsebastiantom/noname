import type { LlmModelRefreshAttempt } from "@noname/contracts";

/**
 * D-044 client reconciliation shared by the tenant and platform LLM consoles.
 *
 * A refresh POST is asynchronous: 202 returns a queued/running attempt and the client polls the
 * attempt read until a terminal state. An ambiguous 5xx/network/timeout on the POST is reconciled
 * by reading the attempt and reloading the model list — never treated as "nothing happened".
 * Polling is bounded; a stalled or unreadable queue ends in a truthful "reload happened, unconfirmed"
 * notice instead of an infinite spinner.
 */

export type ModelRefreshNotice =
  | { kind: "queued" }
  | { kind: "succeeded"; fetched: number; markedUnavailable: number }
  | { kind: "reconciled" };

export interface ModelRefreshRunner {
  trigger: () => Promise<LlmModelRefreshAttempt>;
  read: () => Promise<LlmModelRefreshAttempt>;
  refresh: () => Promise<void>;
  notice: (notice: ModelRefreshNotice) => void;
  pollIntervalMs?: number;
  maxPolls?: number;
  /** Named telemetry for a transient attempt-read retry (defaults to one structured console.warn). */
  onRetry?: (event: ModelRefreshRetryEvent) => void;
}

export interface ModelRefreshRetryEvent {
  poll: number;
  maxPolls: number;
  status?: number;
  code?: string;
}

export const MODEL_REFRESH_POLL_INTERVAL_MS = 1_000;
export const MODEL_REFRESH_MAX_POLLS = 90;

function statusOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

/**
 * Missing status (network failure / timeout) or a 5xx/408 is ambiguous: the server may have
 * accepted the refresh. A typed 4xx is a real refusal and is rethrown without reconciling.
 */
export function isAmbiguousRefreshError(error: unknown): boolean {
  // The server named the queue as unavailable: no attempt was accepted, so surface that specific
  // error instead of losing it in a reconcile that looks like "maybe it ran".
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  if (code === "LLM_MODEL_REFRESH_UNAVAILABLE") return false;
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Repo client pattern is console.warn/error; one named, non-secret event makes retries visible. */
export function logModelRefreshRetry(event: ModelRefreshRetryEvent): void {
  console.warn("[llm-refresh] attempt read failed transiently; retrying", event);
}

async function waitForTerminal(
  read: () => Promise<LlmModelRefreshAttempt>,
  pollIntervalMs: number,
  maxPolls: number,
  onRetry: (event: ModelRefreshRetryEvent) => void,
): Promise<LlmModelRefreshAttempt | null> {
  for (let poll = 0; poll < maxPolls; poll += 1) {
    let attempt: LlmModelRefreshAttempt;
    try {
      attempt = await read();
    } catch (error) {
      // A 404 means no attempt exists for this credential (never started, or another credential
      // owns the provider job): stop and reconcile. A transient 5xx/network failure during polling
      // is retried within the same bound instead of aborting the poll on the first blip.
      const status = statusOf(error);
      if (status !== undefined && status < 500 && status !== 408) return null;
      if (poll === maxPolls - 1) return null;
      const code =
        error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
      onRetry({
        poll: poll + 1,
        maxPolls,
        ...(status !== undefined ? { status } : {}),
        ...(typeof code === "string" && code ? { code } : {}),
      });
      await sleep(pollIntervalMs);
      continue;
    }
    if (attempt.status === "succeeded" || attempt.status === "failed") return attempt;
    if (poll === maxPolls - 1) return null;
    await sleep(pollIntervalMs);
  }
  return null;
}

export async function runModelRefresh(runner: ModelRefreshRunner): Promise<void> {
  const pollIntervalMs = runner.pollIntervalMs ?? MODEL_REFRESH_POLL_INTERVAL_MS;
  const maxPolls = runner.maxPolls ?? MODEL_REFRESH_MAX_POLLS;
  const onRetry = runner.onRetry ?? logModelRefreshRetry;
  let attempt: LlmModelRefreshAttempt | null = null;
  try {
    attempt = await runner.trigger();
  } catch (error) {
    if (!isAmbiguousRefreshError(error)) throw error;
    // Ambiguous POST: the refresh may have been accepted. Read the durable attempt; a 404 means no
    // attempt exists yet and the list reload below still reconciles the visible state.
    try {
      attempt = await runner.read();
    } catch {
      attempt = null;
    }
  }

  if (attempt && attempt.status !== "succeeded" && attempt.status !== "failed") {
    runner.notice({ kind: "queued" });
    const terminal = await waitForTerminal(runner.read, pollIntervalMs, maxPolls, onRetry);
    // A bounded poll timeout keeps the last known non-terminal attempt so it falls through to the
    // reconciled notice below instead of spinning.
    if (terminal) attempt = terminal;
  }

  if (attempt?.status === "succeeded") {
    await runner.refresh();
    runner.notice({
      kind: "succeeded",
      fetched: attempt.fetched ?? 0,
      markedUnavailable: attempt.markedUnavailable ?? 0,
    });
    return;
  }

  if (attempt?.status === "failed") {
    // The attempt failed. Reload the list so the operator sees the real catalogue state, then
    // surface the failure (retryable attempts say so; no automatic retry loop).
    let reloadFailure: string | null = null;
    try {
      await runner.refresh();
    } catch (error) {
      // Keep the attempt failure as the primary actionable error, but do not swallow the failed
      // reload: name both so the operator knows the table may still be stale.
      reloadFailure = error instanceof Error ? error.message : String(error);
    }
    const detail = attempt.error?.trim() || "The model refresh attempt failed";
    const primary = attempt.retryable ? `${detail} (retryable)` : detail;
    throw new Error(
      reloadFailure ? `${primary}; catalogue reload failed: ${reloadFailure}` : primary,
    );
  }

  // No readable attempt or the attempt never became terminal within the bound: reload `/llm/models`
  // and tell the truth — the refresh could not be confirmed.
  await runner.refresh();
  runner.notice({ kind: "reconciled" });
}
