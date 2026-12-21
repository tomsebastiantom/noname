import { isPermissionKey } from "@noname/auth";
import { and, eq, lt } from "drizzle-orm";
import { agentToolPermission, grantHoldsPermission } from "../domains/agent/authority";
import { firstSliceAgentCapabilityAuthorityRegistry } from "../domains/agent/capabilities/first-slice";
import { createCompositeAgentExecutor } from "../domains/agent/composite-executor";
import type { AgentExecutorLifecycleDeps } from "../domains/agent/executor-deps";
import type { AgentKillSwitchStorage } from "../domains/agent/kill-switch/ports";
import { createAgentKillSwitchService } from "../domains/agent/kill-switch/service";
import { createLegacyAgentExecutor } from "../domains/agent/legacy-executor";
import { createAiSdkTransport } from "../domains/agent/native/adapters/ai-sdk";
import { createNativeAgentExecutor } from "../domains/agent/native/executor";
import { createModelGateway, parseModelSpec } from "../domains/agent/native/gateway";
import type { LoopBudget } from "../domains/agent/native/loop";
import type { AgentTaskStorage } from "../domains/agent/ports";
import { type AgentBudgetPolicy, resolveBudgetPolicy } from "../domains/agent/spend";
import type { AgentExecutor } from "../domains/agent/tools";
import { envOpenAiApiKey } from "../domains/ai-generation/llm-env";
import {
  type CapabilityInvocationDeps,
  capabilityLiveCheck,
  projectAuthorizationPermissions,
} from "../domains/capabilities";
import {
  budgetReservations,
  checkRunCapability,
  consumeBudget,
  getBudgetEnvelope,
  getRunRef,
  releaseBudget,
  reserveBudget,
} from "../domains/run-tree";
import type { SecretsService } from "../domains/secrets/ports";
import type { TraceStore } from "../domains/traces";
import type { Database } from "../drizzle";
import { DomainError } from "../kernel/errors/domain-error";
import { noteSwallowed } from "../platform/swallowed";

function envPositive(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function envSpecs(env: NodeJS.ProcessEnv, key: string): string[] {
  const raw = env[key]?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((spec) => {
      const parsed = parseModelSpec(spec);
      return `${parsed.provider}/${parsed.model}`;
    });
}

/**
 * The model specs the native executor may select (the same list its gateway is built with).
 *
 * The worker's tenant allowed-model gate reads this so a tenant policy that does not permit one
 * of the deployment's configured models fails the run closed instead of silently falling back.
 */
export function agentModelSpecs(env: NodeJS.ProcessEnv = process.env): {
  primary: string;
  fallbacks: string[];
} {
  const modelSpec = (env.AGENT_PLANNER_MODEL?.trim() || "openai/gpt-4o-mini").trim();
  const parsedModel = parseModelSpec(modelSpec);
  return {
    primary: `${parsedModel.provider}/${parsedModel.model}`,
    fallbacks: envSpecs(env, "AGENT_NATIVE_FALLBACK_MODELS"),
  };
}

export interface AgentExecutorCompositionDeps {
  db: Database;
  taskStorage: AgentTaskStorage & AgentKillSwitchStorage;
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  /** The deployment tool deps the native executor receives (B2 run-local capabilities included). */
  toolDeps: AgentExecutorLifecycleDeps;
  /** The tenant's spend policy, resolved by composition and passed to the native executor. */
  budget?: AgentExecutorBudgetDeps;
  trace?: TraceStore;
  env?: NodeJS.ProcessEnv;
}

export interface AgentExecutorBudgetDeps {
  policy(orgId: string): Promise<AgentBudgetPolicy>;
  spendSince?(orgId: string, since: Date): Promise<number>;
}

/** Resolve the tenant's agent budget from tenant settings for the executors' run-ceiling checks. */
export function createAgentBudgetExecutorDeps(input: {
  tenantSettings?: {
    get(orgId: string): Promise<{ agentBudget?: Partial<AgentBudgetPolicy> | null } | null>;
  };
  taskStorage?: Pick<AgentTaskStorage, "sumTokensSince">;
}): AgentExecutorBudgetDeps {
  return {
    async policy(orgId) {
      const settings = await input.tenantSettings?.get(orgId);
      return resolveBudgetPolicy(settings?.agentBudget ?? null);
    },
    ...(input.taskStorage
      ? {
          spendSince: (orgId: string, since: Date) =>
            input.taskStorage ? input.taskStorage.sumTokensSince(orgId, since) : Promise.resolve(0),
        }
      : {}),
  };
}

/** Positional wrapper for the composition root; keeps the bootstrap call on one line. */
export function agentExecutorBudget(
  tenantSettings: Parameters<typeof createAgentBudgetExecutorDeps>[0]["tenantSettings"],
  taskStorage: Parameters<typeof createAgentBudgetExecutorDeps>[0]["taskStorage"],
): AgentExecutorBudgetDeps {
  return createAgentBudgetExecutorDeps({ tenantSettings, taskStorage });
}

/**
 * AR-C1/AR-C2 production composition: legacy + native executor in one composite.
 *
 * The native loop is the only execute path for `orchestrate` runs; there is no framework
 * fallback and no selection switch (owner decision 2026-12-20: the legacy framework was removed completely).
 * Model configuration is `AGENT_PLANNER_MODEL` only (the removed aliases are ignored).
 */
export function createAgentExecutorsForServer(deps: AgentExecutorCompositionDeps): AgentExecutor {
  const env = deps.env ?? process.env;
  const executorBudget = deps.budget ?? deps.toolDeps.budget;
  const { primary: primarySpec, fallbacks: fallbackSpecs } = agentModelSpecs(env);
  const configuredAllowlist = envSpecs(env, "AGENT_ALLOWED_MODELS");
  const allowedModels =
    configuredAllowlist.length > 0
      ? configuredAllowlist
      : [...new Set([primarySpec, ...fallbackSpecs])];

  const gateway = createModelGateway({
    allowedModels,
    defaultModel: primarySpec,
    transport: createAiSdkTransport(),
    resolveCredential: createLlmCredentialResolver({ secrets: deps.secrets, env }),
    retry: {
      maxAttempts: envPositive(env, "AGENT_MODEL_MAX_ATTEMPTS", 3),
      attemptTimeoutMs: envPositive(env, "AGENT_MODEL_ATTEMPT_TIMEOUT_MS", 60_000),
      totalDeadlineMs: envPositive(env, "AGENT_MODEL_TOTAL_DEADLINE_MS", 300_000),
    },
  });

  const killSwitch = createAgentKillSwitchService({ storage: deps.taskStorage });

  const native = createNativeAgentExecutor({
    ...deps.toolDeps,
    ...(executorBudget ? { budget: executorBudget } : {}),
    approvals: deps.taskStorage,
    taskStatus: deps.taskStorage,
    gateway,
    budgetLedger: createRunTreeBudgetLedger(deps.db),
    killSwitch,
    checkGrant: createRunGrantCheck(deps.db),
    resolveGrantedCapabilities: (input) => resolveRunGrantedCapabilities(deps.db, input),
    ...(deps.trace ? { trace: deps.trace } : {}),
    modelSpec: primarySpec,
    ...(fallbackSpecs.length > 0 ? { fallbackModelSpecs: fallbackSpecs } : {}),
    reserveTokensPerAttempt: envPositive(env, "AGENT_MODEL_ATTEMPT_RESERVE_TOKENS", 4096),
    ...(env.AGENT_MAX_STEPS ? { maxSteps: envPositive(env, "AGENT_MAX_STEPS", 10) } : {}),
  });

  return createCompositeAgentExecutor({
    legacy: createLegacyAgentExecutor({
      aiPipeline: deps.toolDeps.aiPipeline,
      analytics: deps.toolDeps.analytics,
    }),
    native,
  });
}

/**
 * Resolve the run's stored capability snapshot for tool narrowing. A never-granted capability is
 * not offered (model-visible refusal if guessed); only authority that was held and is later lost
 * aborts the run.
 */
export async function resolveRunGrantedCapabilities(
  db: Database,
  input: { orgId: string; runId: string },
): Promise<readonly string[] | null> {
  const row = await getRunRef(db, input.orgId, input.runId);
  return row?.effectiveCaps ?? null;
}

export function createLlmCredentialResolver(input: {
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  env?: NodeJS.ProcessEnv;
}): (input: {
  orgId: string;
  provider: "openai" | "anthropic";
}) => Promise<{ apiKey: string; source?: string } | null> {
  const env = input.env ?? process.env;
  return async ({ orgId, provider }) => {
    const resolved = await input.secrets.resolveLlmApiKey(orgId, provider);
    if (resolved) {
      if (resolved.provider !== provider) {
        noteSwallowed(
          "composition.agent-executors#credential-provider-mismatch",
          new Error(
            `resolveLlmApiKey returned ${resolved.provider} when ${provider} was requested`,
          ),
        );
        return null;
      }
      return { apiKey: resolved.apiKey, source: resolved.source };
    }
    const envKey =
      provider === "openai"
        ? env.OPENAI_API_KEY?.trim() || (env === process.env ? envOpenAiApiKey() : null)
        : env.ANTHROPIC_API_KEY?.trim() || null;
    return envKey ? { apiKey: envKey, source: "env" } : null;
  };
}

/** The A1 reserve → consume → release ledger as the loop's per-attempt budget port. */
export function createRunTreeBudgetLedger(
  db: Database,
  options: { staleHoldMs?: number; now?: () => Date } = {},
): LoopBudget {
  const staleHoldMs = Math.max(1, options.staleHoldMs ?? 600_000);
  const now = options.now ?? (() => new Date());
  return {
    async reserve(input) {
      // Reserve at most what the run's envelope has left: a per-attempt estimate larger than a
      // small run ceiling must not turn a legitimate run into an immediate budget refusal.
      const envelope = await getBudgetEnvelope(db, { orgId: input.orgId, runId: input.runId });
      if (!envelope) {
        return { ok: false, reason: "unavailable", message: "The run has no budget envelope" };
      }
      const available = envelope.tokenLimit - envelope.tokenReserved - envelope.tokenSpent;
      if (available <= 0) {
        return { ok: false, reason: "budget_exhausted", message: "The run budget is exhausted" };
      }
      const tokens = Math.max(1, Math.min(input.tokens, available));
      try {
        const result = await reserveBudget(db, {
          orgId: input.orgId,
          runId: input.runId,
          idempotencyKey: input.idempotencyKey,
          tokens,
          costMicros: input.costMicros,
          provider: input.provider,
          model: input.model,
          ...(input.ref ? { ref: input.ref } : {}),
        });
        return { ok: true, reservationId: result.reservation.id, tokens };
      } catch (cause) {
        if (cause instanceof DomainError && cause.code === "BUDGET_EXCEEDED") {
          return { ok: false, reason: "budget_exhausted", message: "The run budget is exhausted" };
        }
        if (
          cause instanceof DomainError &&
          (cause.code === "BUDGET_ENVELOPE_NOT_FOUND" ||
            cause.code === "BUDGET_PARENT_ENVELOPE_MISSING")
        ) {
          return {
            ok: false,
            reason: "unavailable",
            message: "The run has no budget envelope",
          };
        }
        throw cause;
      }
    },
    async consume(input) {
      try {
        await consumeBudget(db, {
          orgId: input.orgId,
          reservationId: input.reservationId,
          tokens: input.tokens,
          costMicros: input.costMicros,
          provider: input.provider,
          model: input.model,
          ...(input.ref ? { ref: input.ref } : {}),
        });
        return { ok: true as const };
      } catch (cause) {
        if (cause instanceof DomainError && cause.code === "BUDGET_EXCEEDED") {
          return {
            ok: false as const,
            reason: "budget_exhausted" as const,
            message: "The run budget is exhausted",
          };
        }
        if (
          cause instanceof DomainError &&
          (cause.code === "BUDGET_ENVELOPE_NOT_FOUND" ||
            cause.code === "BUDGET_RESERVATION_NOT_FOUND")
        ) {
          return {
            ok: false as const,
            reason: "unavailable" as const,
            message: "The run budget ledger is unavailable",
          };
        }
        throw cause;
      }
    },
    async release(input) {
      await releaseBudget(db, { orgId: input.orgId, reservationId: input.reservationId });
    },
    async available(input) {
      const envelope = await getBudgetEnvelope(db, { orgId: input.orgId, runId: input.runId });
      if (!envelope) {
        return { ok: false as const, reason: "The run has no budget envelope" };
      }
      const remaining = envelope.tokenLimit - envelope.tokenReserved - envelope.tokenSpent;
      if (remaining <= 0) {
        return { ok: false as const, reason: "The run budget is exhausted" };
      }
      return { ok: true as const };
    },
    async releaseRunHolds(input) {
      // A crashed/reclaimed execution can leave held reservations. Release only holds older than
      // the stale threshold so a concurrent duplicate execution's fresh hold is never stolen; the
      // worker's single-flight claim already prevents normal overlap.
      const cutoff = new Date(now().getTime() - staleHoldMs);
      const held = await db
        .select({ id: budgetReservations.id })
        .from(budgetReservations)
        .where(
          and(
            eq(budgetReservations.orgId, input.orgId),
            eq(budgetReservations.runId, input.runId),
            eq(budgetReservations.status, "held"),
            lt(budgetReservations.updatedAt, cutoff),
          ),
        );
      for (const row of held) {
        await releaseBudget(db, { orgId: input.orgId, reservationId: row.id });
      }
    },
  };
}

/**
 * Run-authority/grant re-check before native loop model and tool calls.
 *
 * The snapshot membership read and the live current-permission hook are the same functions
 * `invokeCapabilityForRun` uses (B1/C-1 review: one implementation, one live-revocation rule).
 */
export function createRunGrantCheck(
  db: Database,
  options: { invocationDeps?: Pick<CapabilityInvocationDeps, "currentPermissions"> } = {},
): (input: {
  orgId: string;
  runId: string;
  capabilityNames: readonly string[];
  toolNames?: readonly string[];
}) => Promise<{ ok: boolean; reason?: string }> {
  const authority = firstSliceAgentCapabilityAuthorityRegistry();
  return async ({ orgId, runId, capabilityNames, toolNames }) => {
    const row = await getRunRef(db, orgId, runId);
    if (!row) return { ok: false, reason: "run_not_found" };
    if (row.effectiveCaps === null) return { ok: false, reason: "authority_snapshot_missing" };
    for (const name of capabilityNames) {
      const definition = authority.definition(name);
      if (!definition?.permission) return { ok: false, reason: "capability_policy_incomplete" };
      const decision = await checkRunCapability(db, {
        orgId,
        runId,
        capability: name,
        liveCheck: capabilityLiveCheck(orgId, definition.permission, options.invocationDeps),
      });
      if (!decision.allowed) {
        return { ok: false, reason: decision.reason ?? "capability_not_granted" };
      }
    }
    // AR-AA1/I1: legacy converted tools are rechecked at dispatch with their declared human
    // permission, using the same live current-permission read as capabilities. A user whose
    // permission was revoked after the run started loses the tool (the run stops fail-closed);
    // approval decisions never add a permission here.
    if (row.actorUserId && toolNames && toolNames.length > 0) {
      const current = await (
        options.invocationDeps?.currentPermissions ?? projectAuthorizationPermissions
      )(orgId, {
        userId: row.actorUserId,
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
      });
      // The live permission read is a flat role-expanded list containing both kernel keys and
      // vertical keys (`commerce:orders_view`). Keep the two vocabularies apart exactly as the
      // run's actor grant does; treating a vertical key as a kernel permission revoked readOrders.
      const grant = {
        permissions: current.filter(isPermissionKey),
        verticalPermissions: current.filter((permission) => !isPermissionKey(permission)),
      };
      for (const tool of toolNames) {
        const permission = agentToolPermission(tool);
        if (!permission) continue;
        if (!grantHoldsPermission(grant, permission)) {
          return { ok: false, reason: `permission_revoked:${tool}` };
        }
      }
    }
    return { ok: true };
  };
}
