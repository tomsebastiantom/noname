import { FIRST_SLICE_AGENT_TOOL_IDS } from "../capabilities/first-slice";

/**
 * AR-C1 native-loop selection.
 *
 * Native is selected for the first-slice agent types (`site_builder`, `localization`) and, when
 * enabled, for an untyped/legacy run whose whole allowlist is the five first-slice tools. Every
 * other type or allowlist stays on Mastra. The switch is real in production composition and
 * dependency-injectable in tests; it is not a test-only branch.
 */
export interface NativeLoopSelection {
  enabled: boolean;
  agentTypes: readonly string[];
  includeUntyped: boolean;
}

export const DEFAULT_NATIVE_AGENT_TYPES = ["site_builder", "localization"] as const;

function envFlag(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return fallback;
  return !["false", "0", "off", "no", "disabled"].includes(normalized);
}

export function nativeLoopSelectionFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): NativeLoopSelection {
  const enabled = envFlag(env.AGENT_NATIVE_LOOP, true);
  const rawTypes = env.AGENT_NATIVE_LOOP_AGENT_TYPES?.trim();
  const agentTypes =
    rawTypes === undefined || rawTypes === ""
      ? [...DEFAULT_NATIVE_AGENT_TYPES]
      : rawTypes.toLowerCase() === "none" || rawTypes === "-"
        ? []
        : rawTypes
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean);
  const includeUntyped = envFlag(env.AGENT_NATIVE_LOOP_UNTYPED, true);
  return { enabled, agentTypes, includeUntyped };
}

export interface NativeSelectionRequest {
  type: string;
  input: Record<string, unknown>;
}

/**
 * Decide whether one execute request can run natively.
 *
 * The allowlist must be an explicit array (never an absent default set) and every entry must be a
 * first-slice tool. A type outside the selected list or a request with any other tool keeps
 * Mastra, so no other agent type or legacy tool regresses.
 */
export function shouldUseNativeLoop(
  selection: NativeLoopSelection,
  request: NativeSelectionRequest,
): boolean {
  if (!selection.enabled) return false;
  if (request.type !== "orchestrate") return false;
  const agentType =
    typeof request.input.agentType === "string" && request.input.agentType.trim()
      ? request.input.agentType.trim()
      : null;
  if (agentType === null) {
    if (!selection.includeUntyped) return false;
  } else if (!selection.agentTypes.includes(agentType)) {
    return false;
  }
  const allowed = request.input.allowedTools;
  if (!Array.isArray(allowed)) return false;
  const expected = new Set<string>(FIRST_SLICE_AGENT_TOOL_IDS);
  return allowed.every((tool) => typeof tool === "string" && expected.has(tool));
}
