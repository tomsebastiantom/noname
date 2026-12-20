import type { CapabilityActor, CapabilityRun } from "@noname/verticals";
import type { CapabilityInvocationDeps } from "../../capabilities";
import type { RunRefRow } from "../../run-tree";

/**
 * AR-B2: what the capability seam needs for one internal agent invocation.
 *
 * The stored `run_refs` row is the source of both records: the run position and the delegating
 * actor were snapshotted when the run was created, and `invokeCapabilityForRun` re-reads the same
 * row to require this prepared context to match it. Nothing here comes from the model or from a
 * task's `input` JSON.
 */
export interface AgentCapabilityRunContext {
  actor: CapabilityActor;
  run: CapabilityRun;
}

/**
 * Resolve the stored run/actor for an agent task. A1's run registry uses the agent task id as
 * the run id (`run_refs.id = agent_tasks.id`), so the worker's task id is the lookup key.
 */
export type AgentCapabilityRunResolver = (input: {
  orgId: string;
  taskId: string;
}) => Promise<AgentCapabilityRunContext | null>;

/**
 * The deployment half of the internal capability seam, wired once at composition.
 *
 * It is the same `CapabilityInvocationDeps` the HTTP/MCP capability paths use (one idempotency
 * store, one audit sink, the same `checkRunCapability` authority read). The difference is the
 * `resolveRun` reader: an agent tool has only a task id at execution time and reads the stored
 * run row instead of receiving an HTTP context.
 */
export interface AgentCapabilityRuntime extends CapabilityInvocationDeps {
  resolveRun?: AgentCapabilityRunResolver;
}

/** Project one stored run row into the prepared actor/run pair the seam takes. */
export function capabilityRunContextFromRow(row: RunRefRow): AgentCapabilityRunContext {
  const actor: CapabilityActor = {
    ...(row.actorUserId ? { userId: row.actorUserId } : {}),
    ...(row.actorAgentKind
      ? {
          agent: {
            kind: row.actorAgentKind,
            ...(row.actorAgentId ? { id: row.actorAgentId } : {}),
          },
        }
      : {}),
    ...(row.grantId ? { grantId: row.grantId } : {}),
    channel: row.channel,
  };
  const run: CapabilityRun = {
    runId: row.id,
    rootRunId: row.rootRunId,
    ...(row.parentRunId ? { parentRunId: row.parentRunId } : {}),
    depth: row.depth,
  };
  return { actor, run };
}
