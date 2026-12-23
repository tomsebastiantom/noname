import type { ModelGateway, ModelReference } from "../llm";
import type { AgentEvalDriver } from "./driver";
import { liveUnavailableError } from "./errors";
import { createNativeEvalDriver, type NativeEvalTelemetry } from "./native-driver";

/**
 * Live-mode adapter (AR-E2 seam, implemented by AR-C2; reworked for the LLM RFC).
 *
 * The model seam is the `llm` runtime gateway and a structured model reference resolved by `llm`
 * selection. There is **no env key and no env model**: a deployment's provider keys live in Vault
 * behind `llm_credentials`, so this adapter is available only when the composition injects a
 * gateway and a model reference. Without them `availability()` is false and `createDriver()` throws
 * `AGENT_EVAL_LIVE_UNAVAILABLE` (CLI exit 2) — it never fabricates a result and never falls back to
 * env or the mock.
 */
export interface AgentEvalLiveAdapter {
  readonly mode: "live";
  readonly model?: ModelReference;
  availability(): { available: boolean; reason: string | null };
  createDriver(): AgentEvalDriver;
}

export interface LiveAgentEvalOptions {
  /** The `llm` gateway wired over the environment's credential resolver and Vault. */
  gateway?: ModelGateway;
  /** Structured model reference resolved through `llm` selection (never a `provider/model` string). */
  model?: ModelReference;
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
    if (!options.model) {
      return {
        available: false,
        reason: "live eval needs a structured model reference {providerId, modelId}",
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
      if (!state.available || !options.gateway || !options.model) {
        throw liveUnavailableError(state.reason ?? "live adapter is unavailable");
      }
      return createNativeEvalDriver({
        mode: "live",
        gateway: options.gateway,
        model: options.model,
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
