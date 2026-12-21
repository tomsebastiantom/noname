import { noteSwallowed } from "../../../platform/swallowed";
import type { ToolCall } from "./types";

/**
 * AR-AA1: execute the parked model batch on the resumed execution's first loop iteration.
 *
 * Kept out of `loop.ts` so the main model loop body stays unchanged for review. The caller
 * supplies its normal `executeBatch`, which runs every call through the loop's tool path
 * (spans, hooks, guards, action accounting, invalid-argument/policy handling); this helper only
 * performs the resume-specific limit and budget preflight and maps failures to loop stops.
 */
export type ResumedBatchOutcome =
  | { kind: "ok"; toolCallsUsed: number }
  | { kind: "limit"; toolCallsUsed: number }
  | { kind: "budget"; reason?: string }
  | { kind: "budget_failed" }
  | { kind: "error"; cause: unknown };

export async function executeResumedParkedBatch(input: {
  calls: readonly ToolCall[];
  maxToolCalls: number;
  toolCallsUsed: number;
  executeBatch: (calls: readonly ToolCall[]) => Promise<unknown>;
  budget?: {
    available?(args: { orgId: string; runId: string }): Promise<{ ok: boolean; reason?: string }>;
  };
  orgId: string;
  runId: string;
}): Promise<ResumedBatchOutcome> {
  const calls = [...input.calls];
  if (input.toolCallsUsed + calls.length > input.maxToolCalls) {
    return { kind: "limit", toolCallsUsed: input.toolCallsUsed };
  }
  if (input.budget?.available) {
    try {
      const available = await input.budget.available({ orgId: input.orgId, runId: input.runId });
      if (!available.ok)
        return { kind: "budget", ...(available.reason ? { reason: available.reason } : {}) };
    } catch (cause) {
      noteSwallowed("agent.native.resume-batch#budget-check", cause);
      return { kind: "budget_failed" };
    }
  }
  try {
    await input.executeBatch(calls);
    return { kind: "ok", toolCallsUsed: input.toolCallsUsed + calls.length };
  } catch (cause) {
    return { kind: "error", cause };
  }
}
