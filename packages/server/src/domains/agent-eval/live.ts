import { noteSwallowed } from "../../platform/swallowed";
import {
  createAiSdkTransport,
  createModelGateway,
  type ModelGateway,
  parseModelSpec,
} from "../agent/native";
import type { AgentEvalDriver } from "./driver";
import { liveUnavailableError } from "./errors";
import { createNativeEvalDriver, type NativeEvalTelemetry } from "./native-driver";

/**
 * Live-mode adapter (AR-E2 seam, implemented by AR-C2).
 *
 * It supplies an `AgentEvalDriver` over the C1 `ModelGateway` (single-step AI SDK transport) and
 * the real native executor/tool definitions. Suite loading, assertions, result rows and metrics
 * are shared with fixture mode. It never replays a fixture transcript and never fabricates a
 * result: a missing provider credential makes `availability()` false and `createDriver()` throws
 * `AGENT_EVAL_LIVE_UNAVAILABLE` (CLI exit 2).
 */
export interface AgentEvalLiveAdapter {
  readonly mode: "live";
  readonly modelSpec?: string;
  availability(): { available: boolean; reason: string | null };
  createDriver(): AgentEvalDriver;
}

export interface LiveAgentEvalOptions {
  env?: NodeJS.ProcessEnv;
  /** `provider/model`; defaults to AGENT_PLANNER_MODEL / openai/gpt-4o-mini. */
  modelSpec?: string;
  /** Injected gateway for tests and the parity/report runner; production uses the C1 gateway. */
  gateway?: ModelGateway;
  /** Bound the live smoke's single-step output; never set in the fixture path. */
  maxOutputTokens?: number;
  maxSteps?: number;
  telemetry?: (entry: NativeEvalTelemetry) => void;
}

function envKey(env: NodeJS.ProcessEnv, provider: "openai" | "anthropic"): string | null {
  if (provider === "openai") {
    if (env.OPENAI_API_KEY?.trim()) return env.OPENAI_API_KEY.trim();
    // OpenAI-compatible local proxies (LiteLLM/OpenRouter dev setups) accept a placeholder key
    // only when a base URL is configured and this is not production; same rule as llm-env.ts.
    if (env.OPENAI_BASE_URL?.trim() && env.NODE_ENV !== "production") return "sk-local";
    return null;
  }
  return env.ANTHROPIC_API_KEY?.trim() || null;
}

/** The OpenAI-compatible base URL from the same env the adapter reads credentials/model from. */
function envBaseUrl(env: NodeJS.ProcessEnv): string | null {
  return env.OPENAI_BASE_URL?.trim() || env.LITELLM_PROXY_URL?.trim() || null;
}

export function createLiveEval(options: LiveAgentEvalOptions = {}): AgentEvalLiveAdapter {
  const env = options.env ?? process.env;
  const modelSpec = (
    options.modelSpec?.trim() ||
    env.AGENT_PLANNER_MODEL?.trim() ||
    "openai/gpt-4o-mini"
  ).trim();

  const availability = (): { available: boolean; reason: string | null } => {
    if (options.gateway) return { available: true, reason: null };
    let provider: "openai" | "anthropic";
    try {
      provider = parseModelSpec(modelSpec).provider;
    } catch (cause) {
      noteSwallowed("agent-eval.live#model-config", cause);
      return {
        available: false,
        reason: `model configuration is invalid: ${modelSpec}`,
      };
    }
    if (!envKey(env, provider)) {
      return {
        available: false,
        reason: `no credential is configured for ${provider}`,
      };
    }
    return { available: true, reason: null };
  };

  return {
    mode: "live",
    modelSpec,
    availability,
    createDriver() {
      const state = availability();
      if (!state.available) {
        throw liveUnavailableError(state.reason ?? "live adapter is unavailable");
      }
      let gateway = options.gateway;
      if (!gateway) {
        const parsed = parseModelSpec(modelSpec);
        const primary = `${parsed.provider}/${parsed.model}`;
        const apiKey = envKey(env, parsed.provider);
        gateway = createModelGateway({
          allowedModels: [primary],
          defaultModel: primary,
          // Pass the same env's base URL through: an injected env that changes the key must not
          // silently keep the process-wide base URL.
          transport: createAiSdkTransport({ baseURL: envBaseUrl(env) }),
          resolveCredential: async () => (apiKey ? { apiKey, source: "env" } : null),
          retry: { maxAttempts: 2, attemptTimeoutMs: 45_000, totalDeadlineMs: 90_000 },
        });
      }
      return createNativeEvalDriver({
        mode: "live",
        gateway,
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
  "live mode needs a configured provider credential and the C1 model gateway";

export function createUnavailableLiveEval(): AgentEvalLiveAdapter {
  return {
    mode: "live",
    availability: () => ({ available: false, reason: LIVE_EVAL_UNAVAILABLE_REASON }),
    createDriver() {
      throw liveUnavailableError(LIVE_EVAL_UNAVAILABLE_REASON);
    },
  };
}
