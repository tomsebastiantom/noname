import type {
  AttemptAdmissionArgs,
  AttemptUsageInput,
  RunAdmissionArgs,
} from "../domains/agent/llm-runtime";
import type { LlmDomain, LlmRunSelection } from "../domains/llm";

/**
 * Thin adapter from the agent run-path ports to the `llm` service's admission/usage methods.
 *
 * The enforcement itself lives in `domains/llm/service.ts` (`assertRunAdmission`,
 * `assertAttemptAdmission`, `recordUsage`) — review round 1 P2-6 moved per-attempt admission into the
 * `llm` domain so it validates the candidate against the resolved selection and reuses the
 * selection's usage instead of reading `llm.storage` from composition. This module only maps the
 * agent-facing shapes; it holds no policy and touches no storage.
 *
 * - `assertRunAdmission`: the run's selected model/credential/funding and org/user/key monthly caps.
 * - `assertAttemptAdmission`: the concrete credential/model/funding the gateway is about to call
 *   (fallback key or cross-model platform fallback), re-checked before the provider request.
 * - `recordUsage`: one `llm_usage` row per committed provider attempt (attribution, RFC §5.4).
 */
export interface LlmRunAdmission {
  assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection>;
  assertAttemptAdmission(input: AttemptAdmissionArgs): Promise<void>;
  recordUsage(input: AttemptUsageInput): Promise<void>;
}

export function createLlmRunAdmission(llm: Pick<LlmDomain, "service">): LlmRunAdmission {
  return {
    async assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection> {
      const result = await llm.service.assertRunAdmission({
        orgId: input.orgId,
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.credentialId ? { credentialId: input.credentialId } : {}),
      });
      return result.selection;
    },

    async assertAttemptAdmission(input: AttemptAdmissionArgs): Promise<void> {
      await llm.service.assertAttemptAdmission({
        orgId: input.orgId,
        ...(input.userId !== undefined ? { userId: input.userId } : {}),
        ...(input.agentType !== undefined ? { agentType: input.agentType } : {}),
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
        model: input.model,
        funding: input.funding,
        credentialId: input.credentialId,
        providerId: input.providerId,
        ...(input.runTokensUsed !== undefined ? { runTokensUsed: input.runTokensUsed } : {}),
        ...(input.upcomingTokens !== undefined ? { upcomingTokens: input.upcomingTokens } : {}),
      });
    },

    async recordUsage(input: AttemptUsageInput): Promise<void> {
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
    },
  };
}
