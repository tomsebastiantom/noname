import type { LlmGenerationRuntime, LlmGenerationSelection } from "../domains/ai-generation";
import {
  LLM_CHANNELS,
  type LlmDomain,
  type LlmModelFallback,
  type LlmRunSelection,
  type ModelAttemptLifecycle,
  type ModelGateway,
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
export function platformFallbacksFor(selection: LlmRunSelection): LlmModelFallback[] {
  const platformDefault = selection.policy.platform.defaultModel;
  if (
    selection.funding !== "tenant" ||
    !selection.policy.allowPlatformFallback ||
    !selection.policy.platform.available ||
    !platformDefault ||
    (platformDefault.providerId === selection.model.providerId &&
      platformDefault.modelId === selection.model.modelId)
  ) {
    return [];
  }
  return [{ ...platformDefault, funding: "platform" }];
}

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
      },
      async afterAttempt(outcome) {
        if (outcome.status !== "ok" && outcome.reachedModel !== true) return;
        const mapped = tokensFromProviderUsage(outcome.usage);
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
      });
      const fallbackModels = platformFallbacksFor(selection);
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
