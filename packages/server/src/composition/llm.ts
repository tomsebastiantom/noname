import type { AgentLlmRuntime, RunAdmissionArgs } from "../domains/agent/llm-runtime";
import { createLlmGenerationResolver } from "../domains/ai-generation";
import {
  createAgentRunSelectionResolver,
  createAiSdkTransport,
  createLlmDomain,
  createLlmVaultFromEnv,
  createModelGateway,
  LLM_CHANNELS,
  type LlmDomain,
  type LlmModelRefreshQueuePort,
  type LlmRefreshAuditSink,
  type LlmRunSelection,
  type ModelGateway,
  vaultConfigFromEnv,
} from "../domains/llm";
import { createPostgresLlmStorage } from "../domains/llm/adapters/postgres";
import type { Database } from "../drizzle";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import { createLlmGenerationRuntime } from "./llm-generation";
import { createBullmqLlmRefreshQueue, startLlmRefreshWorker } from "./llm-refresh-queue";
import { createLlmRunAdmission } from "./llm-run-admission";

/**
 * LLM composition root (extracted from `bootstrap.ts` for the bootstrap-size ratchet).
 *
 * Builds the `llm` domain over Postgres storage + the Vault adapter and the two gateway flavours:
 * - generation gateway: one provider attempt per call (the AI pipeline owns its bounded retry);
 * - agent runtime seams: the credential resolver, the run-selection resolver (the agent executor
 *   composes its own gateway with the `AGENT_MODEL_*` retry mechanics), and the admission/usage
 *   ports the agent run path calls.
 *
 * There is no env key/base URL/model configuration here: only the Vault bootstrap settings
 * (`VAULT_ADDR`/`VAULT_TOKEN`/...). A missing Vault config fails closed at credential resolution with
 * the typed `LLM_VAULT_UNCONFIGURED` error.
 *
 * Limit enforcement seams (LLM RFC 6.3-6.4):
 * - `assertRunAdmission`: pre-run org/user/key monthly admission (`llm.service.assertRunAdmission`),
 *   used at task creation and again by the worker before claim;
 * - `assertAttemptAdmission`: per-attempt re-check for the concrete credential/model the gateway is
 *   about to call (fallback model/key), using the same llm limits + usage ledger;
 * - `recordUsage`: one `llm_usage` row per committed provider attempt, attributed to run/task/user/
 *   key/funding. Wired for both agent-loop and generation attempts (tool-called runs inherit the
 *   starter's user/org/run context so they cannot escape user/key caps).
 */
export interface LlmComposition {
  llm: LlmDomain;
  generationGateway: ModelGateway;
  /** Per-org provider resolver for the AI pipeline (`AIPipelineDomainDeps.resolveProvider`). */
  generationProviderResolver: ReturnType<typeof createLlmGenerationResolver>;
  /** Worker-channel run-selection resolver (the executor-facing adapter). */
  resolveRunSelection: LlmAgentRuntimeSelectionResolver;
  /** The agent executor's LLM seams (`AgentExecutorCompositionDeps.llm`). */
  agentLlm: AgentLlmRuntime;
}

type LlmAgentRuntimeSelectionResolver = ReturnType<typeof createAgentRunSelectionResolver>;

export function createLlmComposition(input: {
  db: Database;
  env?: NodeJS.ProcessEnv;
  /** Audit sink for the durable model-refresh worker (the composition root injects evidence). */
  audit?: LlmRefreshAuditSink;
  workerErrorSink?: ErrorObservationSink | null;
}): LlmComposition {
  const env = input.env ?? process.env;
  const vaultConfig = vaultConfigFromEnv(env);
  // Lazy and composition-scoped: the queue port, its bounded lock client and its mutex are created
  // on the first refresh request/read (not at CLI/config boot) and reused for the process lifetime.
  let refreshQueuePort: ReturnType<typeof createBullmqLlmRefreshQueue> | null = null;
  const getRefreshQueuePort = () => (refreshQueuePort ??= createBullmqLlmRefreshQueue());
  const llm = createLlmDomain({
    storage: createPostgresLlmStorage(input.db),
    vault: createLlmVaultFromEnv(env),
    refreshQueue: {
      enqueue: (job) => getRefreshQueuePort().enqueue(job),
      read: (providerId, credentialId) => getRefreshQueuePort().read(providerId, credentialId),
    } satisfies LlmModelRefreshQueuePort,
    ...(vaultConfig?.pathPrefix ? { vaultPathPrefix: vaultConfig.pathPrefix } : {}),
  });
  // D-044: the durable, provider-keyed refresh worker requires a real audit sink. Without one
  // (e.g. the live-eval CLI composition) the worker is not started rather than silently skipping
  // the required audit; RUN_WORKERS=false also leaves it off.
  if (input.audit) startLlmRefreshWorker(llm.service, input.audit, input.workerErrorSink ?? null);

  const runAdmission = createLlmRunAdmission(llm);

  const generationGateway = createModelGateway({
    transport: createAiSdkTransport(),
    resolveCredentials: llm.credentialResolver,
    retry: { maxAttempts: 1, attemptTimeoutMs: 60_000, totalDeadlineMs: 120_000 },
  });

  const generationRuntime = createLlmGenerationRuntime({
    llm,
    runAdmission,
    gateway: generationGateway,
  });
  const generationProviderResolver = createLlmGenerationResolver(generationRuntime);
  const resolveRunSelection = createAgentRunSelectionResolver(llm.selection, {
    channel: LLM_CHANNELS.worker,
  });

  const agentLlm: AgentLlmRuntime = {
    credentialResolver: llm.credentialResolver,
    resolveRunSelection,
    async assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection> {
      return runAdmission.assertRunAdmission(input);
    },
    assertAttemptAdmission: runAdmission.assertAttemptAdmission,
    recordUsage: runAdmission.recordUsage,
  };

  return {
    llm,
    generationGateway,
    generationProviderResolver,
    resolveRunSelection,
    agentLlm,
  };
}
