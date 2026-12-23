import { createLlmComposition } from "../../composition/llm";
import { createDatabase } from "../../drizzle";
import { noteSwallowed } from "../../platform/swallowed";
import {
  createAgentRunSelectionResolver,
  createAiSdkTransport,
  createModelGateway,
  LLM_CHANNELS,
  type LlmAgentRunSelectionInput,
  type LlmAgentRunSelectionResolver,
  type ModelGateway,
  type ModelReference,
} from "../llm";

/**
 * Live-eval composition for the agent-eval CLI (review S5).
 *
 * `agent-eval --mode=live` used to rely on `OPENAI_API_KEY`/`ANTHROPIC_API_KEY` + `AGENT_PLANNER_MODEL`.
 * Under the LLM RFC there is no env key or env model: the CLI now builds the real `llm` runtime the
 * same way the API/worker composition does, over Postgres (`DATABASE_URL`) and Vault
 * (`VAULT_ADDR`/`VAULT_TOKEN`). Selection runs per case against the case's org (the fixture tenant
 * id) and the evaluator channel, so the model + funding path + explicit credential are resolved by
 * policy exactly like a worker run. Missing DATABASE_URL or Vault config is a clear exit-2
 * `AGENT_EVAL_LIVE_UNAVAILABLE` reason, never a fallback.
 */
export interface LiveEvalRuntime {
  gateway: ModelGateway;
  resolveRunSelection: LlmAgentRunSelectionResolver;
  close(): Promise<void>;
}

export type LiveEvalRuntimeResult =
  | { ok: true; runtime: LiveEvalRuntime }
  | { ok: false; reason: string };

export function createLiveEvalRuntime(
  input: {
    env?: NodeJS.ProcessEnv;
    /** Explicit `--model-provider`/`--model` choice; validated by `llm` selection (typed error if not allowed). */
    requestedModel?: ModelReference | null;
  } = {},
): LiveEvalRuntimeResult {
  const env = input.env ?? process.env;
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return {
      ok: false,
      reason:
        "DATABASE_URL is required for live eval: the model/credential selection is read from the llm tables, not from env",
    };
  }
  if (!env.VAULT_ADDR?.trim() || !env.VAULT_TOKEN?.trim()) {
    return {
      ok: false,
      reason:
        "VAULT_ADDR and VAULT_TOKEN are required for live eval: LLM provider keys are Vault-only (no env key fallback)",
    };
  }
  const db = createDatabase(databaseUrl);
  const composition = createLlmComposition({ db, env });
  const gateway = createModelGateway({
    transport: createAiSdkTransport(),
    resolveCredentials: composition.llm.credentialResolver,
    retry: { maxAttempts: 2, attemptTimeoutMs: 45_000, totalDeadlineMs: 90_000 },
  });
  const selection = createAgentRunSelectionResolver(composition.llm.selection, {
    channel: LLM_CHANNELS.agentEval,
  });
  const requested = input.requestedModel ?? null;
  const resolveRunSelection: LlmAgentRunSelectionResolver = (request: LlmAgentRunSelectionInput) =>
    selection({ ...request, ...(requested ? { requestedModel: requested } : {}) });
  return {
    ok: true,
    runtime: {
      gateway,
      resolveRunSelection,
      async close() {
        const client = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client;
        try {
          await client?.end?.();
        } catch (cause) {
          // Observable pool-close failure (review: no silent catch); the process is exiting anyway.
          noteSwallowed("agent-eval.live-runtime#pool-close", cause);
        }
      },
    },
  };
}
