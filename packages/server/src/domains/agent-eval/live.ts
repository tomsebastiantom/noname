import type { AgentLlmRuntime } from "../agent/llm-runtime";
import type {
  LlmAgentRunSelectionResolver,
  LlmFunding,
  ModelGateway,
  ModelReference,
} from "../llm";
import type { AgentEvalDriver } from "./driver";
import { liveUnavailableError } from "./errors";
import { createNativeEvalDriver, type NativeEvalTelemetry } from "./native-driver";

/**
 * Live-mode adapter (AR-E2 seam, implemented by AR-C2; reworked for the LLM RFC).
 *
 * The model seam is the `llm` runtime gateway plus either a structured model reference or the `llm`
 * selection resolver (the composition root composes both over Postgres + Vault; see
 * `composition/agent-eval-live.ts`). There is
 * **no env key and no env model**: provider keys live in Vault behind `llm_credentials`, and the
 * model/default comes from `llm` policy. Without an injected gateway + model/resolver `availability()`
 * is false and `createDriver()` throws `AGENT_EVAL_LIVE_UNAVAILABLE` (CLI exit 2) - it never
 * fabricates a result and never falls back to env or the mock.
 */
export interface AgentEvalLiveAdapter {
  readonly mode: "live";
  readonly model?: ModelReference;
  availability(): { available: boolean; reason: string | null };
  createDriver(): AgentEvalDriver;
}

/** Runtime seams the composition root builds for live mode (gateway + per-case selection resolver). */
export interface AgentEvalLiveRuntime {
  gateway: ModelGateway;
  resolveRunSelection: LlmAgentRunSelectionResolver;
  /** Production composition's per-attempt admission/usage hooks (forwarded to the executor). */
  assertAttemptAdmission?: AgentLlmRuntime["assertAttemptAdmission"];
  recordUsage?: AgentLlmRuntime["recordUsage"];
  close(): Promise<void>;
}

export type AgentEvalLiveRuntimeResult =
  | { ok: true; runtime: AgentEvalLiveRuntime }
  | { ok: false; reason: string };

/** Injected by the composition root entry; the domain CLI never imports DB/Vault/composition code. */
export type AgentEvalLiveRuntimeFactory = (input: {
  requestedModel?: ModelReference | null;
  env?: NodeJS.ProcessEnv;
}) => AgentEvalLiveRuntimeResult;

export interface LiveAgentEvalOptions {
  /** The `llm` gateway wired over the environment's credential resolver and Vault. */
  gateway?: ModelGateway;
  /** Structured model reference resolved through `llm` selection (never a `provider/model` string). */
  model?: ModelReference;
  /**
   * `llm` selection resolver (executor-facing): resolves the model + pinned funding/credential/policy
   * context per run (and honors an explicit requested model from the CLI flags). Takes precedence
   * over the static `model` reference.
   */
  resolveRunSelection?: LlmAgentRunSelectionResolver;
  /** Production composition's per-attempt admission/usage hooks (optional for static seam tests). */
  assertAttemptAdmission?: AgentLlmRuntime["assertAttemptAdmission"];
  recordUsage?: AgentLlmRuntime["recordUsage"];
  /**
   * Static-seam selection context (test/eval callers that pass `model` instead of the resolver):
   * pinned funding path, explicit BYOK credential, user and channel forwarded to every model call.
   * The production CLI path always uses `resolveRunSelection`; a static caller that omits these
   * resolves with the resolver in the gateway when it is wired, otherwise the gateway sees no pin.
   */
  funding?: LlmFunding;
  credentialId?: string;
  userId?: string | null;
  channel?: string | null;
  /** Bound the live smoke's single-step output; never set in the fixture path. */
  maxOutputTokens?: number;
  maxSteps?: number;
  telemetry?: (entry: NativeEvalTelemetry) => void;
}

export function createLiveEval(options: LiveAgentEvalOptions = {}): AgentEvalLiveAdapter {
  const availability = (): { available: boolean; reason: string | null } => {
    if (!options.gateway) {
      return {
        available: false,
        reason:
          "live eval needs an injected model gateway (the llm runtime gateway over Vault-backed credentials); env keys are not read",
      };
    }
    if (!options.model && !options.resolveRunSelection) {
      return {
        available: false,
        reason:
          "live eval needs a structured model reference {providerId, modelId} or an llm selection resolver",
      };
    }
    return { available: true, reason: null };
  };

  return {
    mode: "live",
    ...(options.model ? { model: options.model } : {}),
    availability,
    createDriver() {
      const state = availability();
      if (
        !state.available ||
        !options.gateway ||
        (!options.model && !options.resolveRunSelection)
      ) {
        throw liveUnavailableError(state.reason ?? "live adapter is unavailable");
      }
      return createNativeEvalDriver({
        mode: "live",
        gateway: options.gateway,
        ...(options.model ? { model: options.model } : {}),
        ...(options.resolveRunSelection
          ? { resolveRunSelection: options.resolveRunSelection }
          : {}),
        ...(options.assertAttemptAdmission
          ? { assertAttemptAdmission: options.assertAttemptAdmission }
          : {}),
        ...(options.recordUsage ? { recordUsage: options.recordUsage } : {}),
        ...(options.funding ? { funding: options.funding } : {}),
        ...(options.credentialId ? { credentialId: options.credentialId } : {}),
        ...(options.userId !== undefined ? { userId: options.userId } : {}),
        ...(options.channel !== undefined ? { channel: options.channel } : {}),
        ...(options.maxOutputTokens !== undefined
          ? { maxOutputTokens: options.maxOutputTokens }
          : {}),
        ...(options.maxSteps !== undefined ? { maxSteps: options.maxSteps } : {}),
        ...(options.telemetry ? { telemetry: options.telemetry } : {}),
      });
    },
  };
}

/** Explicit unavailable adapter for tests and callers that want to prove live is not faked. */
export const LIVE_EVAL_UNAVAILABLE_REASON =
  "live mode needs an injected llm gateway and a structured model reference";

export function createUnavailableLiveEval(): AgentEvalLiveAdapter {
  return {
    mode: "live",
    availability: () => ({ available: false, reason: LIVE_EVAL_UNAVAILABLE_REASON }),
    createDriver() {
      throw liveUnavailableError(LIVE_EVAL_UNAVAILABLE_REASON);
    },
  };
}
