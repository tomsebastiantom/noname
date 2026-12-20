import type { AgentEvalDriver } from "./driver";
import { liveUnavailableError } from "./errors";

/**
 * Live-mode adapter interface (AR-E2 seam for AR-C1).
 *
 * AR-C1 owns the model gateway and the native loop. When it exists it supplies
 * an adapter that returns an `AgentEvalDriver`; the driver receives the same
 * `AgentEvalDriverInput` as the fixture driver and returns the same
 * `AgentEvalObservation`. Suite loading, assertions, result rows and metrics
 * are therefore unchanged between fixture and live runs.
 *
 * Until then the default adapter is explicitly unavailable — `--mode=live`
 * fails with `AGENT_EVAL_LIVE_UNAVAILABLE` instead of silently reporting a
 * fixture result as live.
 */
export interface AgentEvalLiveAdapter {
  readonly mode: "live";
  availability(): { available: boolean; reason: string | null };
  createDriver(): AgentEvalDriver;
}

export const LIVE_EVAL_UNAVAILABLE_REASON =
  "the model gateway/native agent loop (AR-C1) is not implemented yet; fixture mode is the CI path";

export function createUnavailableLiveAdapter(): AgentEvalLiveAdapter {
  return {
    mode: "live",
    availability: () => ({ available: false, reason: LIVE_EVAL_UNAVAILABLE_REASON }),
    createDriver() {
      throw liveUnavailableError(LIVE_EVAL_UNAVAILABLE_REASON);
    },
  };
}
