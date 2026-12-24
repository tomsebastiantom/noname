import type {
  AttemptAdmissionArgs,
  AttemptUsageInput,
  RunAdmissionArgs,
} from "../domains/agent/llm-runtime";
import {
  assertLimitAdmission,
  evaluateLimitAdmission,
  type LlmDomain,
  type LlmRunSelection,
  llmError,
  monthlyUsageByScope,
  usagePeriodOf,
  withLimits,
} from "../domains/llm";

/**
 * LLM RFC 6.3-6.4 run admission, per-attempt admission and usage attribution, bound to one `llm`
 * domain. Extracted from `composition/llm.ts` so the enforcement rules can be tested directly over
 * the real `llm` service/selection/storage with an in-memory adapter (no database, no Vault).
 *
 * - `assertRunAdmission`: resolve the selection + enforce org/user/key monthly caps
 *   (`llm.service.assertRunAdmission`). Called at task creation and again by the worker before claim.
 * - `assertAttemptAdmission`: re-check the concrete credential/model the gateway is about to call.
 *   The run's first candidate was admitted above; a fallback key or a fallback model on another
 *   funding path has its own per-key cap and possibly different path layers, so it is checked here
 *   before any provider request.
 * - `recordUsage`: one `llm_usage` row per committed provider attempt (attribution, RFC 5.4).
 */
export interface LlmRunAdmission {
  assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection>;
  assertAttemptAdmission(input: AttemptAdmissionArgs): Promise<void>;
  recordUsage(input: AttemptUsageInput): Promise<void>;
}

export function createLlmRunAdmission(
  llm: Pick<LlmDomain, "service" | "selection" | "storage">,
  options: { now?: () => Date } = {},
): LlmRunAdmission {
  const now = options.now ?? (() => new Date());

  async function assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection> {
    const result = await llm.service.assertRunAdmission({
      orgId: input.orgId,
      ...(input.userId !== undefined ? { userId: input.userId } : {}),
      ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.credentialId ? { credentialId: input.credentialId } : {}),
    });
    return result.selection;
  }

  async function assertAttemptAdmission(input: AttemptAdmissionArgs): Promise<void> {
    // Resolve the path's org/user limits for the attempted model + funding. A pinned funding path
    // still re-validates the model against that path's current allowlist (policy changes mid-run
    // fail closed).
    const selection = await llm.selection.resolveRunSelection({
      orgId: input.orgId,
      userId: input.userId ?? null,
      agentType: input.agentType ?? null,
      channel: input.channel ?? null,
      model: input.model,
      funding: input.funding,
    });
    const candidate = await llm.storage.getCredential(input.credentialId);
    if (!candidate) {
      throw llmError("LLM_CREDENTIAL_NOT_FOUND", "The attempted LLM credential was not found", {
        credentialId: input.credentialId,
      });
    }
    const limits = {
      org: selection.limits.org,
      user: selection.limits.user,
      // The key's own cap layered over the path's org layers - exactly the key-scope rule
      // (`limits.credential` = org layers + key caps, never user/member narrowing).
      credential: withLimits(selection.limits.org, candidate.limits),
    };
    const period = usagePeriodOf(now());
    const usage = await monthlyUsageByScope(llm.storage, {
      orgId: input.orgId,
      period,
      funding: input.funding,
      userId: input.userId ?? null,
      credentialId: input.credentialId,
    });
    assertLimitAdmission(
      evaluateLimitAdmission({
        limits,
        usage,
        userId: input.userId ?? null,
        credentialId: input.credentialId,
        runTokensUsed: input.runTokensUsed,
        upcomingTokens: 0,
      }),
    );
  }

  async function recordUsage(input: AttemptUsageInput): Promise<void> {
    await llm.service.recordUsage({
      orgId: input.orgId,
      userId: input.userId,
      agentType: input.agentType,
      runId: input.runId,
      taskId: input.taskId,
      credentialId: input.credentialId,
      providerId: input.providerId,
      funding: input.funding,
      model: input.model,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      tokensTotal: input.tokensTotal,
    });
  }

  return { assertRunAdmission, assertAttemptAdmission, recordUsage };
}
