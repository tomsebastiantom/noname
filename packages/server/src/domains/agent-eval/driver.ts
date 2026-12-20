import type { FixtureTenantRuntime } from "./fixture/runtime";
import { createNativeEvalDriver } from "./native-driver";
import type { AgentEvalFixture, AgentEvalMode } from "./suite";
import type { AgentEvalObservation } from "./types";

/**
 * The runner seam (AR-E2, AR-C2).
 *
 * A driver receives one case's prompt/fixture/tenant runtime and returns the shared observation
 * shape; the suite runner, assertions, result rows and metrics are identical for fixture and live
 * runs. AR-C2 removed the framework fallback: every driver drives the real native executor and
 * real tool definitions; fixture mode swaps only the model for a deterministic replay/script
 * gateway.
 */
export interface AgentEvalDriverInput {
  caseId: string;
  stepId?: string;
  agentType: string;
  prompt: string;
  input: Record<string, unknown>;
  fixture: AgentEvalFixture;
  tenant: FixtureTenantRuntime["tenant"];
  /** Shared across chain steps so an applied draft is visible to the next agent. */
  runtime: FixtureTenantRuntime;
}

export interface AgentEvalDriver {
  readonly mode: AgentEvalMode;
  execute(input: AgentEvalDriverInput): Promise<AgentEvalObservation>;
}

/**
 * Deterministic fixture-mode driver: recorded model turns or the deterministic catalogue script,
 * replayed through the real native executor + real tool definitions. It reaches no network.
 */
export function createFixtureDriver(): AgentEvalDriver {
  return createNativeEvalDriver({ mode: "fixture" });
}
