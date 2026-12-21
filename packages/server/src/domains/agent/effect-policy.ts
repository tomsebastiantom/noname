import { agentToolEffect } from "@noname/contracts";

/**
 * AR-AA1: the one execution policy for a tool call (RFC §5).
 *
 * `auto` runs within the actor's I1 ceiling (reads and inert proposals); `approval` pauses the
 * concrete call after its arguments were parsed and validated; `deny` is never offered. The
 * policy is derived from the effect-class table and fails closed for an unknown tool or an
 * uninspectable argument value (anything that is not a plain record cannot be hashed/bounded).
 *
 * The policy may narrow further with runtime context in future, but it must never widen I1: it
 * only decides whether an already-authorized call needs a person's per-call decision.
 */
export type ToolCallDecision = "auto" | "approval" | "deny";

export interface ToolCallPolicyInput {
  tool: string;
  /** Parsed/validated arguments; an uninspectable value fails closed. */
  args: unknown;
  /** Reserved for callable narrowing (e.g. draft target vs published target). */
  runContext?: unknown;
}

export function isInspectableArgs(args: unknown): args is Record<string, unknown> {
  if (typeof args !== "object" || args === null) return false;
  if (Array.isArray(args)) return false;
  const prototype = Object.getPrototypeOf(args);
  return prototype === Object.prototype || prototype === null;
}

export function effectPolicyForToolCall(input: ToolCallPolicyInput): ToolCallDecision {
  const effect = agentToolEffect(input.tool);
  if (!effect) return "deny";
  switch (effect) {
    case "read":
    case "propose":
      return "auto";
    case "external_effect":
    case "live_write":
      // Fail closed: a guarded effect whose arguments cannot be safely inspected is never
      // auto-approved and never parked with a fabricated hash.
      return isInspectableArgs(input.args) ? "approval" : "deny";
    case "publish_send":
      return "deny";
  }
}
