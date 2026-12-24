import { AgentRunFatalError } from "../domains/agent/run-fatal";
import type { LlmGenerationRuntime, LlmGenerationSelection } from "../domains/ai-generation";
import {
  LLM_CHANNELS,
  type LlmDomain,
  type ModelAttemptLifecycle,
  type ModelGateway,
  platformFallbackModels,
  tokensFromProviderUsage,
} from "../domains/llm";
import type { LlmRunAdmission } from "./llm-run-admission";

/**
 * Generation (and tool-side generation) runtime over the `llm` domain.
 *
 * Extracted from `composition/llm.ts` so the actor propagation, cross-model platform fallback and
 * per-attempt admission/usage lifecycle can be tested over the real `llm` selection + admission
 * without a database. A generation call started by an agent tool carries the run's actor
 * (`userId`/`agentType`/`channel`/`runId`/`taskId`/`runTokensUsed`), so it selects under the same
 * user/agent scope, is admitted against the same org/user/key caps and run ceiling, and attributes
 * its usage to that run/task. A plain HTTP generation call has no actor (org-level selection,
 * null run attribution).
 */
export function createLlmGenerationRuntime(input: {
  llm: Pick<LlmDomain, "selection">;
  runAdmission: LlmRunAdmission;
  gateway: ModelGateway;
}): LlmGenerationRuntime {
  const { llm, runAdmission, gateway } = input;

  function generationLifecycle(
    orgId: string,
    actor?: {
      userId?: string | null;
      agentType?: string | null;
      channel?: string | null;
      runId?: string | null;
      taskId?: string | null;
      runTokensUsed?: number;
    },
  ): ModelAttemptLifecycle {
    return {
      async beforeAttempt(context) {
        try {
          await runAdmission.assertAttemptAdmission({
            orgId,
            userId: actor?.userId ?? null,
            agentType: actor?.agentType ?? null,
            channel: actor?.channel ?? LLM_CHANNELS.aiGeneration,
            model: { providerId: context.providerId, modelId: context.modelId },
            providerId: context.providerId,
            credentialId: context.credentialId,
            funding: context.funding,
            runTokensUsed: actor?.runTokensUsed ?? 0,
            attempt: context.attempt,
          });
        } catch (cause) {
          // A typed LLM refusal keeps its code; an I/O failure checking admission fails closed too.
          throw new AgentRunFatalError(
            cause,
            cause instanceof Error && "code" in cause ? String(cause.code) : "limit_check_failed",
            cause instanceof Error ? cause.message : "The run's LLM limit could not be checked",
          );
        }
      },
      async afterAttempt(outcome) {
        if (outcome.status !== "ok" && outcome.reachedModel !== true) return;
        const mapped = tokensFromProviderUsage(outcome.usage);
        try {
          await runAdmission.recordUsage({
            orgId,
            userId: actor?.userId ?? null,
            agentType: actor?.agentType ?? null,
            runId: actor?.runId ?? null,
            taskId: actor?.taskId ?? null,
            credentialId: outcome.credentialId,
            providerId: outcome.providerId,
            funding: outcome.funding,
            model: outcome.modelId,
            tokensIn: mapped.tokensIn,
            tokensOut: mapped.tokensOut,
            tokensTotal: mapped.tokensTotal,
          });
        } catch (cause) {
          // Losing a usage row/tokens must fail the run closed, never complete silently.
          throw new AgentRunFatalError(
            cause,
            "usage_accounting_failed",
            "The run's LLM usage could not be recorded",
          );
        }
      },
    };
  }

  return {
    gateway,
    async resolveModel({ orgId, actor }): Promise<LlmGenerationSelection> {
      const selection = await llm.selection.resolveRunSelection({
        orgId,
        ...(actor?.userId ? { userId: actor.userId } : {}),
        ...(actor?.agentType ? { agentType: actor.agentType } : {}),
        channel: actor?.channel ?? LLM_CHANNELS.aiGeneration,
        ...(actor?.model ? { model: actor.model } : {}),
        ...(actor?.credentialId ? { credentialId: actor.credentialId } : {}),
        ...(actor?.funding ? { funding: actor.funding } : {}),
      });
      const fallbackModels = platformFallbackModels(selection.policy, {
        funding: selection.funding,
        model: selection.model,
      });
      return {
        model: selection.model,
        ...(fallbackModels.length > 0 ? { fallbackModels } : {}),
        credentialId: selection.explicitCredentialId,
        funding: selection.funding,
        userId: selection.userId,
        agentType: selection.agentType,
        channel: selection.channel,
        lifecycle: generationLifecycle(orgId, actor),
      };
    },
  };
}
