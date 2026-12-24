import { createLlmGenerationResolver, type LlmGenerationRuntime } from "../domains/ai-generation";
import {
  createAgentRunSelectionResolver,
  createAiSdkTransport,
  createLlmDomain,
  createLlmVaultFromEnv,
  createModelGateway,
  LLM_CHANNELS,
  type LlmAgentRunSelectionResolver,
  type LlmDomain,
  type ModelGateway,
  vaultConfigFromEnv,
} from "../domains/llm";
import { createPostgresLlmStorage } from "../domains/llm/adapters/postgres";
import type { Database } from "../drizzle";
import type { AgentLlmRuntime } from "./agent-executors";

/**
 * LLM composition root (extracted from `bootstrap.ts` for the bootstrap-size ratchet).
 *
 * Builds the `llm` domain over Postgres storage + the Vault adapter and the two gateway flavours:
 * - generation gateway: one provider attempt per call (the AI pipeline owns its bounded retry);
 * - agent runtime seams: the credential resolver plus the run-selection resolver (the agent executor
 *   composes its own gateway with the `AGENT_MODEL_*` retry mechanics).
 *
 * There is no env key/base URL/model configuration here: only the Vault bootstrap settings
 * (`VAULT_ADDR`/`VAULT_TOKEN`/...). A missing Vault config fails closed at credential resolution with
 * the typed `LLM_VAULT_UNCONFIGURED` error.
 */
export interface LlmComposition {
  llm: LlmDomain;
  generationGateway: ModelGateway;
  /** Per-org provider resolver for the AI pipeline (`AIPipelineDomainDeps.resolveProvider`). */
  generationProviderResolver: ReturnType<typeof createLlmGenerationResolver>;
  /** Worker-channel run-selection resolver (the executor-facing adapter). */
  resolveRunSelection: LlmAgentRunSelectionResolver;
  /** The agent executor's LLM seams (`AgentExecutorCompositionDeps.llm`). */
  agentLlm: AgentLlmRuntime;
}

export function createLlmComposition(input: {
  db: Database;
  env?: NodeJS.ProcessEnv;
}): LlmComposition {
  const env = input.env ?? process.env;
  const vaultConfig = vaultConfigFromEnv(env);
  const llm = createLlmDomain({
    storage: createPostgresLlmStorage(input.db),
    vault: createLlmVaultFromEnv(env),
    ...(vaultConfig?.pathPrefix ? { vaultPathPrefix: vaultConfig.pathPrefix } : {}),
  });

  const generationGateway = createModelGateway({
    transport: createAiSdkTransport(),
    resolveCredentials: llm.credentialResolver,
    retry: { maxAttempts: 1, attemptTimeoutMs: 60_000, totalDeadlineMs: 120_000 },
  });
  const generationRuntime: LlmGenerationRuntime = {
    gateway: generationGateway,
    async resolveModel({ orgId }) {
      const selection = await llm.selection.resolveRunSelection({
        orgId,
        channel: LLM_CHANNELS.aiGeneration,
      });
      return {
        model: selection.model,
        credentialId: selection.explicitCredentialId,
        funding: selection.funding,
        userId: selection.userId,
        agentType: selection.agentType,
        channel: selection.channel,
      };
    },
  };
  const generationProviderResolver = createLlmGenerationResolver(generationRuntime);
  const resolveRunSelection = createAgentRunSelectionResolver(llm.selection, {
    channel: LLM_CHANNELS.worker,
  });
  return {
    llm,
    generationGateway,
    generationProviderResolver,
    resolveRunSelection,
    agentLlm: { credentialResolver: llm.credentialResolver, resolveRunSelection },
  };
}
