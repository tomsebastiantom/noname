import type { CapabilityActor } from "@noname/verticals";
import type {
  CapabilityIdempotencyStore,
  CapabilityInvocationDeps,
  IdempotencyClaim,
} from "../../capabilities";
import type { RunRefRow } from "../../run-tree";
import { FIRST_SLICE_AGENT_CAPABILITY_NAMES } from "./first-slice";
import type { AgentCapabilityRuntime } from "./runtime";

/**
 * Test-only doubles for the AR-B2 capability seam.
 *
 * The permissive runtime mirrors a wiring a unit test can use without a database: it resolves any
 * task id to one fixture actor/run and allows every first-slice capability in the snapshot. The
 * strict seam tests build their own authority decisions; this helper is deliberately never
 * imported by production modules.
 */
export function createMemoryCapabilityIdempotencyStore(): CapabilityIdempotencyStore {
  type Row = {
    requestHash: string;
    status: "processing" | "completed" | "failed";
    claimToken: string;
    result?: unknown;
    error?: { message: string; status?: number };
  };
  const rows = new Map<string, Row>();
  const keyOf = (orgId: string, capability: string, idempotencyKey: string) =>
    `${orgId}\u0000${capability}\u0000${idempotencyKey}`;

  return {
    async claim(orgId, capability, idempotencyKey, requestHash): Promise<IdempotencyClaim> {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing) {
        const claimToken = `claim-${rows.size + 1}`;
        rows.set(key, { requestHash, status: "processing", claimToken });
        return { kind: "claimed", claimToken };
      }
      if (existing.requestHash !== requestHash) return { kind: "conflict" };
      if (existing.status === "completed") return { kind: "replay", result: existing.result };
      if (existing.status === "failed") {
        const claimToken = `claim-${rows.size + 1}`;
        rows.set(key, { requestHash, status: "processing", claimToken });
        return { kind: "claimed", claimToken };
      }
      return { kind: "in_progress" };
    },
    async complete(orgId, capability, idempotencyKey, claimToken, result) {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing || existing.claimToken !== claimToken || existing.status !== "processing")
        return;
      rows.set(key, { ...existing, status: "completed", result });
    },
    async fail(orgId, capability, idempotencyKey, claimToken, error) {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing || existing.claimToken !== claimToken || existing.status !== "processing")
        return;
      rows.set(key, { ...existing, status: "failed", error });
    },
    async deleteExpiredBefore() {
      return 0;
    },
  };
}

export interface PermissiveAgentCapabilityRuntimeOptions {
  actor?: CapabilityActor;
  effectiveCaps?: readonly string[];
  idempotency?: CapabilityIdempotencyStore;
  extra?: Partial<CapabilityInvocationDeps>;
}

export const FIXTURE_CAPABILITY_ACTOR: CapabilityActor = {
  userId: "user-fixture",
  agent: { kind: "internal", id: "fixture-agent" },
  channel: "internal",
};

function runRowFor(
  orgId: string,
  runId: string,
  actor: CapabilityActor,
  effectiveCaps: readonly string[],
): RunRefRow {
  return {
    id: runId,
    orgId,
    kind: "agent",
    rootRunId: runId,
    parentRunId: null,
    depth: 0,
    agentType: null,
    registeredAgentId: null,
    actorUserId: actor.userId ?? null,
    actorAgentKind: actor.agent?.kind ?? null,
    actorAgentId: actor.agent?.id ?? null,
    grantId: actor.grantId ?? null,
    channel: actor.channel,
    effectiveCaps: [...effectiveCaps],
    createdAt: new Date(),
  };
}

export function createPermissiveAgentCapabilityRuntime(
  options: PermissiveAgentCapabilityRuntimeOptions = {},
): AgentCapabilityRuntime {
  const actor = options.actor ?? FIXTURE_CAPABILITY_ACTOR;
  const effectiveCaps = options.effectiveCaps ?? Object.values(FIRST_SLICE_AGENT_CAPABILITY_NAMES);
  return {
    idempotency: options.idempotency ?? createMemoryCapabilityIdempotencyStore(),
    runAuthority: async ({ orgId, runId, capability }) => {
      const run = runRowFor(orgId, runId, actor, effectiveCaps);
      return effectiveCaps.includes(capability)
        ? { allowed: true, run }
        : { allowed: false, reason: "capability_not_granted", run };
    },
    resolveRun: async ({ taskId }) => ({
      actor,
      run: { runId: taskId, rootRunId: taskId, depth: 0 },
    }),
    ...options.extra,
  };
}
