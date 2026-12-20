import { firstSliceAgentCapabilityAuthorityRegistry } from "../domains/agent/capabilities/first-slice";
import { createCompositeAgentExecutor } from "../domains/agent/composite-executor";
import type { AgentKillSwitchStorage } from "../domains/agent/kill-switch/ports";
import { createAgentKillSwitchService } from "../domains/agent/kill-switch/service";
import { createLegacyAgentExecutor } from "../domains/agent/legacy-executor";
import { createMastraExecutor, type MastraExecutorDeps } from "../domains/agent/mastra/executor";
import { createAiSdkTransport } from "../domains/agent/native/adapters/ai-sdk";
import { createNativeAgentExecutor } from "../domains/agent/native/executor";
import { createModelGateway, parseModelSpec } from "../domains/agent/native/gateway";
import type { LoopBudget } from "../domains/agent/native/loop";
import { nativeLoopSelectionFromEnv, shouldUseNativeLoop } from "../domains/agent/native/selection";
import type { AgentTaskStorage } from "../domains/agent/ports";
import type { AgentExecutor } from "../domains/agent/tools";
import { envOpenAiApiKey } from "../domains/ai-generation/llm-env";
import { type CapabilityInvocationDeps, capabilityLiveCheck } from "../domains/capabilities";
import {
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

export interface AgentExecutorCompositionDeps {
  db: Database;
  taskStorage: AgentTaskStorage & AgentKillSwitchStorage;
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  /** The same deployment tool deps the Mastra executor receives (B2 run-local capabilities included). */
  toolDeps: MastraExecutorDeps;
  trace?: TraceStore;
  env?: NodeJS.ProcessEnv;
}

/**
 * AR-C1 production composition: legacy + Mastra + native executor in one composite.
 *
 * Native selection is driven by `AGENT_NATIVE_LOOP` / `AGENT_NATIVE_LOOP_AGENT_TYPES` (plus the
 * untyped flag) and the request's agent type + all-first-slice allowlist. Everything else keeps
 * Mastra, so removing or disabling the native switch is a config-only rollback.
 */
export function createAgentExecutorsForServer(deps: AgentExecutorCompositionDeps): AgentExecutor {
  const env = deps.env ?? process.env;
  const selection = nativeLoopSelectionFromEnv(env);
  const modelSpec = (
    env.AGENT_NATIVE_MODEL?.trim() ||
    env.MASTRA_PLANNER_MODEL?.trim() ||
    "openai/gpt-4o-mini"
  ).trim();
  const parsedModel = parseModelSpec(modelSpec);
  const primarySpec = `${parsedModel.provider}/${parsedModel.model}`;
  const fallbackSpecs = envSpecs(env, "AGENT_NATIVE_FALLBACK_MODELS");
  const configuredAllowlist = envSpecs(env, "AGENT_ALLOWED_MODELS");
  const allowedModels =
    configuredAllowlist.length > 0
      ? configuredAllowlist
      : [...new Set([primarySpec, ...fallbackSpecs])];

  const gateway = createModelGateway({
    allowedModels,
    defaultModel: primarySpec,
    transport: createAiSdkTransport(),
    resolveCredential: async ({ orgId, provider }) => {
      const resolved = await deps.secrets.resolveLlmApiKey(orgId, provider);
      if (resolved) return { apiKey: resolved.apiKey, source: resolved.source };
      const envKey =
        provider === "openai" ? envOpenAiApiKey() : env.ANTHROPIC_API_KEY?.trim() || null;
      return envKey ? { apiKey: envKey, source: "env" } : null;
    },
    retry: {
      maxAttempts: envPositive(env, "AGENT_MODEL_MAX_ATTEMPTS", 3),
      attemptTimeoutMs: envPositive(env, "AGENT_MODEL_ATTEMPT_TIMEOUT_MS", 60_000),
      totalDeadlineMs: envPositive(env, "AGENT_MODEL_TOTAL_DEADLINE_MS", 300_000),
    },
  });

  const killSwitch = createAgentKillSwitchService({ storage: deps.taskStorage });

  const native = createNativeAgentExecutor({
    ...deps.toolDeps,
    approvals: deps.taskStorage,
    taskStatus: deps.taskStorage,
    gateway,
    budgetLedger: createRunTreeBudgetLedger(deps.db),
    killSwitch,
    checkGrant: createRunGrantCheck(deps.db),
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
    mastra: createMastraExecutor({
      ...deps.toolDeps,
      approvals: deps.taskStorage,
      taskStatus: deps.taskStorage,
    }),
    native,
    useNative: (request) => shouldUseNativeLoop(selection, request),
  });
}

/** The A1 reserve → consume → release ledger as the loop's per-attempt budget port. */
export function createRunTreeBudgetLedger(db: Database): LoopBudget {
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
        return { ok: true, reservationId: result.reservation.id };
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
      await consumeBudget(db, {
        orgId: input.orgId,
        reservationId: input.reservationId,
        tokens: input.tokens,
        costMicros: input.costMicros,
        provider: input.provider,
        model: input.model,
        ...(input.ref ? { ref: input.ref } : {}),
      });
    },
    async release(input) {
      await releaseBudget(db, { orgId: input.orgId, reservationId: input.reservationId });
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
}) => Promise<{ ok: boolean; reason?: string }> {
  const authority = firstSliceAgentCapabilityAuthorityRegistry();
  return async ({ orgId, runId, capabilityNames }) => {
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
    return { ok: true };
  };
}
