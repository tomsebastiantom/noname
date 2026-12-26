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
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 408;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTerminal(
  read: () => Promise<LlmModelRefreshAttempt>,
  pollIntervalMs: number,
  maxPolls: number,
): Promise<LlmModelRefreshAttempt | null> {
  for (let poll = 0; poll < maxPolls; poll += 1) {
    let attempt: LlmModelRefreshAttempt;
    try {
      attempt = await read();
    } catch {
      // The attempt read itself failed (404 before any attempt, or queue unavailable): reconcile
      // the list rather than retry the read forever.
      return null;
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
    const terminal = await waitForTerminal(runner.read, pollIntervalMs, maxPolls);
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
    try {
      await runner.refresh();
    } catch {
      // The original failure is the actionable error; a failed reload must not replace it.
    }
    const detail = attempt.error?.trim() || "The model refresh attempt failed";
    throw new Error(attempt.retryable ? `${detail} (retryable)` : detail);
  }

  // No readable attempt or the attempt never became terminal within the bound: reload `/llm/models`
  // and tell the truth — the refresh could not be confirmed.
  await runner.refresh();
  runner.notice({ kind: "reconciled" });
}
