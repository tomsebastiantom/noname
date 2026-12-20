import type { CapabilityActor, CapabilityRun } from "@noname/verticals";
import { noteSwallowed } from "../../../platform/swallowed";
import {
  firstSliceAgentCapabilityAuthorityRegistry,
  firstSliceCapabilityNamesForToolIds,
} from "../../agent/capabilities/first-slice";
import type { AgentCapabilityRuntime } from "../../agent/capabilities/runtime";
import type {
  CapabilityCallAuditEvent,
  CapabilityIdempotencyStore,
  IdempotencyClaim,
} from "../../capabilities";
import { capabilityExposuresForChannel } from "../../capabilities";
import { deriveEffectiveCapabilities, type RunRefRow } from "../../run-tree";

/**
 * In-memory AgentCapabilityRuntime for eval fixture runs (AR-E2 × AR-B2).
 *
 * AR-B2 routes the five first-slice tools through the shared capability seam, which requires
 * `deps.capabilities`: a stored-run resolver, `checkRunCapability`-equivalent authority, the
 * idempotency store, audit sink, live permission check and extension gate. Fixture mode has no
 * database, so this module supplies the same seam over the fixture run:
 *
 * - `resolveRun` returns the fixture actor/run (task id is the run id, as in AR-A1);
 * - `runAuthority` reads the fixture run snapshot: the five internal capability names selected
 *   by the run's resolved tool allowlist (`firstSliceCapabilityNamesForToolIds`) — the same
 *   ceiling AR-B2 derives from the agent's catalogue line;
 * - the live revocation hook is still invoked and is answered from the fixture grant, so a
 *   revoked/ungranted permission denies exactly as the stored run would;
 * - commands use an in-memory idempotency store, extensions are installed only when the tenant
 *   fixture lists them (default-deny), and every call is appended to a recording audit sink.
 *
 * It is deliberately not production authorization: production wires the Postgres
 * `checkRunCapability` and the shared `agent_approvals`/evidence stores.
 */

type StoredRow = {
  requestHash: string;
  status: "processing" | "completed" | "failed";
  claimToken: string;
  result?: unknown;
  error?: { message: string; status?: number };
};

export function createEvalMemoryIdempotencyStore(): CapabilityIdempotencyStore {
  const rows = new Map<string, StoredRow>();
  const keyOf = (orgId: string, capability: string, idempotencyKey: string) =>
    `${orgId}\u0000${capability}\u0000${idempotencyKey}`;
  let claimSequence = 0;

  return {
    async claim(orgId, capability, idempotencyKey, requestHash): Promise<IdempotencyClaim> {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing) {
        claimSequence += 1;
        const claimToken = `eval-claim-${claimSequence}`;
        rows.set(key, { requestHash, status: "processing", claimToken });
        return { kind: "claimed", claimToken };
      }
      if (existing.requestHash !== requestHash) return { kind: "conflict" };
      if (existing.status === "completed") return { kind: "replay", result: existing.result };
      if (existing.status === "failed") {
        claimSequence += 1;
        const claimToken = `eval-claim-${claimSequence}`;
        rows.set(key, { requestHash, status: "processing", claimToken });
        return { kind: "claimed", claimToken };
      }
      return { kind: "in_progress" };
    },
    async complete(orgId, capability, idempotencyKey, claimToken, result) {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing || existing.claimToken !== claimToken || existing.status !== "processing") {
        return;
      }
      rows.set(key, { ...existing, status: "completed", result });
    },
    async fail(orgId, capability, idempotencyKey, claimToken, error) {
      const key = keyOf(orgId, capability, idempotencyKey);
      const existing = rows.get(key);
      if (!existing || existing.claimToken !== claimToken || existing.status !== "processing") {
        return;
      }
      rows.set(key, { ...existing, status: "failed", error });
    },
    async deleteExpiredBefore() {
      return 0;
    },
  };
}

export interface EvalCapabilityRuntimeInput {
  tenantOrgId: string;
  /** The fixture task id; AR-A1 uses the agent task id as the run id. */
  runId: string;
  agentType: string;
  registeredAgentId: string;
  onBehalfOf: string;
  permissions: readonly string[];
  verticalPermissions?: readonly string[];
  /** The resolved run allowlist (registered ∩ catalogue); its first-slice tools map to caps. */
  allowedTools: readonly string[];
  installedExtensions?: readonly string[];
  createdAt?: Date;
}

export interface EvalCapabilityRuntime {
  runtime: AgentCapabilityRuntime;
  audit: CapabilityCallAuditEvent[];
  actor: CapabilityActor;
  run: CapabilityRun;
  runRow: RunRefRow;
  effectiveCaps: string[];
}

export function createEvalCapabilityRuntime(
  input: EvalCapabilityRuntimeInput,
): EvalCapabilityRuntime {
  const audit: CapabilityCallAuditEvent[] = [];
  const permissions = [...input.permissions, ...(input.verticalPermissions ?? [])];
  const authorityRegistry = firstSliceAgentCapabilityAuthorityRegistry();
  const allowedNames = firstSliceCapabilityNamesForToolIds(input.allowedTools);
  const channelExposures = capabilityExposuresForChannel("internal");
  const channelCapabilities = allowedNames.filter((name) => {
    const definition = authorityRegistry.definition(name);
    if (!definition) return false;
    return channelExposures.some((exposure) => exposure === definition.exposure);
  });
  // Same intersection as production: agent ceiling ∩ catalogue ∩ channel exposure ∩
  // delegating fixture grant permissions. A missing permission is not granted, not revoked.
  const derived = deriveEffectiveCapabilities({
    grantCapabilities: allowedNames,
    catalogueCapabilities: authorityRegistry.names(),
    userPermissions: permissions,
    channelCapabilities,
    permissionOf: (capability) => authorityRegistry.definition(capability)?.permission ?? null,
  });
  const effectiveCaps = derived.ok ? derived.capabilities : [];
  const onBehalfOf = input.onBehalfOf.trim();
  const actor: CapabilityActor = {
    ...(onBehalfOf ? { userId: onBehalfOf } : {}),
    agent: { kind: "internal", id: input.registeredAgentId },
    channel: "internal",
  };
  const run: CapabilityRun = { runId: input.runId, rootRunId: input.runId, depth: 0 };
  const runRow: RunRefRow = {
    id: input.runId,
    orgId: input.tenantOrgId,
    kind: "agent",
    rootRunId: input.runId,
    parentRunId: null,
    depth: 0,
    agentType: input.agentType,
    registeredAgentId: input.registeredAgentId,
    actorUserId: actor.userId ?? null,
    actorAgentKind: actor.agent?.kind ?? null,
    actorAgentId: actor.agent?.id ?? null,
    grantId: actor.grantId ?? null,
    channel: actor.channel,
    effectiveCaps: [...effectiveCaps],
    createdAt: input.createdAt ?? new Date("2026-12-19T00:00:00.000Z"),
  };
  const installedExtensions = new Set(input.installedExtensions ?? []);
  const idempotency = createEvalMemoryIdempotencyStore();

  const runtime: AgentCapabilityRuntime = {
    idempotency,
    resolveRun: async ({ orgId, taskId }) =>
      orgId === input.tenantOrgId && taskId === input.runId ? { actor, run } : null,
    runAuthority: async ({ orgId, runId, capability, liveCheck }) => {
      if (orgId !== input.tenantOrgId || runId !== input.runId) {
        return { allowed: false, reason: "run_not_found" };
      }
      if (!effectiveCaps.includes(capability)) {
        return { allowed: false, reason: "capability_not_granted", run: runRow };
      }
      if (liveCheck) {
        try {
          const allowed = await liveCheck({
            orgId,
            runId,
            capability,
            run: runRow,
          });
          if (!allowed) return { allowed: false, reason: "revoked", run: runRow };
        } catch (cause) {
          noteSwallowed("agent-eval.capabilities#live-check", cause);
          return { allowed: false, reason: "revocation_check_failed", run: runRow };
        }
      }
      return { allowed: true, run: runRow };
    },
    currentPermissions: async (orgId, currentActor) =>
      orgId === input.tenantOrgId &&
      (onBehalfOf ? currentActor.userId === onBehalfOf : currentActor.userId === undefined)
        ? permissions
        : [],
    isExtensionInstalled: async (orgId, extension) =>
      orgId === input.tenantOrgId && installedExtensions.has(extension),
    audit: (event) => {
      audit.push(event);
    },
  };

  return { runtime, audit, actor, run, runRow, effectiveCaps };
}
