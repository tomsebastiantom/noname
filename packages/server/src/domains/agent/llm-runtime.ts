import type { LlmFunding, LlmModelRef } from "@noname/contracts";
import type {
  LlmAgentRunSelectionResolver,
  LlmRunSelection,
  ModelCredentialResolver,
  ModelReference,
} from "../llm";

/**
 * The `llm` seams the agent run path consumes (LLM RFC 6, plan v3 L3).
 *
 * `agent` never reads `llm_*` tables and never computes limits itself: selection, admission,
 * per-attempt admission and usage attribution are ports the composition root implements over the
 * `llm` service/storage. That keeps `domains/llm` the single policy/limit authority while the agent
 * loop stays the run mechanic (budget envelope, rate/concurrency limiter, tool ceiling).
 */

export interface RunAdmissionArgs {
  orgId: string;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  /** Explicit model choice `{providerId, modelId}`; absent resolves the policy default. */
  model?: LlmModelRef | null;
  /** Explicit BYOK credential choice; platform credentials are routed, never named. */
  credentialId?: string | null;
}

/** One provider attempt chosen by the gateway: re-check org/user/key caps for THAT credential. */
export interface AttemptAdmissionArgs {
  orgId: string;
  userId?: string | null;
  agentType?: string | null;
  channel?: string | null;
  model: ModelReference;
  providerId: string;
  credentialId: string;
  funding: LlmFunding;
  /** Tokens already charged to this run (the llm per-run token ceiling is checked here). */
  runTokensUsed: number;
  /** 1-based attempt index within the gateway's retry loop. */
  attempt: number;
}

/** One committed provider attempt, attributed to the run/task/user and paying key. */
export interface AttemptUsageInput {
  orgId: string;
  userId: string | null;
  agentType: string | null;
  /** The agent run/task; null for a generation call that is not part of a run (HTTP generation). */
  runId: string | null;
  taskId: string | null;
  credentialId: string;
  providerId: string;
  funding: LlmFunding;
  model: string;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
}

export interface AgentLlmRuntime {
  /** The `llm` credential-resolver port (selection + Vault); the gateway is built in composition. */
  credentialResolver: ModelCredentialResolver;
  /** Executor-facing selection resolver (model + explicit BYOK credential + pinned context). */
  resolveRunSelection: LlmAgentRunSelectionResolver;
  /**
   * Resolve the run selection and enforce org/user/key monthly admission in one call (the `llm`
   * `assertRunAdmission` port). Used before creating/enqueueing an agent task and again by the
   * worker before claim.
   */
  assertRunAdmission(input: RunAdmissionArgs): Promise<LlmRunSelection>;
  /**
   * Re-check admission for the concrete credential the gateway is about to call. The first candidate
   * was checked by `assertRunAdmission`; a fallback model or a second credential in the ordered
   * candidate list has its own per-key cap (and possibly a different funding path), so it must be
   * checked before the provider call.
   */
  assertAttemptAdmission?(input: AttemptAdmissionArgs): Promise<void>;
  /** Write one `llm_usage` row per committed provider attempt (attribution, RFC 5.4). */
  recordUsage?(input: AttemptUsageInput): Promise<void>;
}

/** Narrower seam the agent service/worker need (selection + admission only). */
export type AgentRunLlm = Pick<AgentLlmRuntime, "assertRunAdmission">;
