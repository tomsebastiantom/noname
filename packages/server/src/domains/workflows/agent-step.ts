import { createHash } from "node:crypto";
import type { TraceContext, TraceSpanRef } from "../traces";
import type { AgentStepChild } from "./ports";

/**
 * AR-D1 — the durable parent → agent-child link and the deterministic child identity.
 *
 * The link lives in the parent's `facts` under the reserved key `__agent`, guarded by the same
 * rule as the nested-workflow link: a step id can never collide with it (step ids start with a
 * lowercase letter), and `publicRunFacts` strips it from every read view.
 *
 * The child itself is a real `agent_tasks` row whose id is also its A1 `run_refs.id`. That id is
 * derived from `(orgId, parentRunId, stepId, attempt)`, so a retried dispatch after a crash finds
 * the same child even if the parent's link write never happened. A fresh child after a *started*
 * child failed is an explicit opt-in and uses the next attempt number (a new id, a new envelope
 * and therefore a new reservation path).
 */
export const AGENT_LINK_FACT = "__agent";
/** The workflow run's own trace context (one per run, shared by its agent steps). */
export const RUN_TRACE_FACT = "__trace";

export interface WorkflowRunTrace {
  context: TraceContext;
  /** A run-level E1 span ref when composition wires a trace store; refs only. */
  spanRef?: TraceSpanRef;
}

export interface AgentLink {
  childRunId: string;
  agentType: string;
  /** 0 for the first dispatch; each explicitly retried attempt increments it. */
  attempt: number;
  /** The step trace context, kept across park and wake (D-5). */
  trace: TraceContext;
  /** E1 span ref when a trace store is wired; a ref only, never span detail. */
  spanRef?: TraceSpanRef;
  /** ISO instant for a parent-side timeout; absent means no deadline (no polling). */
  deadlineAt?: string;
}

/** Deterministic UUID-shaped id for one agent child attempt. */
export function agentStepChildRunId(
  orgId: string,
  parentRunId: string,
  stepId: string,
  attempt = 0,
): string {
  const digest = createHash("sha256")
    .update(`noname:workflow-agent-step:${orgId}:${parentRunId}:${stepId}:${attempt}`)
    .digest("hex");
  const variant = ((Number.parseInt(digest.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-${variant}${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

export type AgentLinkRead =
  | { state: "absent" }
  | { state: "corrupt"; raw: unknown }
  | { state: "ok"; link: AgentLink };

function isTraceContext(value: unknown): value is TraceContext {
  if (typeof value !== "object" || value === null) return false;
  const trace = value as Record<string, unknown>;
  return (
    typeof trace.traceId === "string" &&
    typeof trace.spanId === "string" &&
    typeof trace.runId === "string" &&
    typeof trace.rootRunId === "string"
  );
}

function isSpanRef(value: unknown): value is TraceSpanRef {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    typeof ref.orgId === "string" &&
    typeof ref.kind === "string" &&
    typeof ref.startedAt === "string" &&
    isTraceContext(ref.context) &&
    typeof ref.attributes === "object" &&
    ref.attributes !== null
  );
}

export function readAgentLink(facts: Record<string, unknown>, stepId: string): AgentLinkRead {
  const all = facts[AGENT_LINK_FACT];
  if (typeof all !== "object" || all === null) return { state: "absent" };
  const link = (all as Record<string, unknown>)[stepId];
  if (link === undefined) return { state: "absent" };
  if (typeof link !== "object" || link === null) return { state: "corrupt", raw: link };
  const value = link as Partial<AgentLink>;
  if (
    typeof value.childRunId !== "string" ||
    value.childRunId === "" ||
    typeof value.agentType !== "string" ||
    value.agentType === "" ||
    typeof value.attempt !== "number" ||
    !Number.isInteger(value.attempt) ||
    value.attempt < 0 ||
    !isTraceContext(value.trace) ||
    (value.spanRef !== undefined && !isSpanRef(value.spanRef)) ||
    (value.deadlineAt !== undefined && typeof value.deadlineAt !== "string")
  ) {
    return { state: "corrupt", raw: link };
  }
  return {
    state: "ok",
    link: {
      childRunId: value.childRunId,
      agentType: value.agentType,
      attempt: value.attempt,
      trace: value.trace,
      ...(value.spanRef ? { spanRef: value.spanRef } : {}),
      ...(value.deadlineAt ? { deadlineAt: value.deadlineAt } : {}),
    },
  };
}

/** Read the run's persisted trace context; an unreadable value is treated as absent. */
export function readRunTrace(facts: Record<string, unknown>): WorkflowRunTrace | null {
  const value = facts[RUN_TRACE_FACT];
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (!isTraceContext(record.context)) return null;
  if (record.spanRef !== undefined && !isSpanRef(record.spanRef)) return null;
  return {
    context: record.context,
    ...(record.spanRef ? { spanRef: record.spanRef } : {}),
  };
}

export function withRunTrace(
  facts: Record<string, unknown>,
  trace: WorkflowRunTrace,
): Record<string, unknown> {
  return { ...facts, [RUN_TRACE_FACT]: trace };
}

/** Every readable agent link a run holds — normally the one step it is parked on. */
export function agentLinks(
  facts: Record<string, unknown>,
): Array<{ stepId: string; link: AgentLink }> {
  const all = facts[AGENT_LINK_FACT];
  if (typeof all !== "object" || all === null) return [];
  const links: Array<{ stepId: string; link: AgentLink }> = [];
  for (const stepId of Object.keys(all as Record<string, unknown>)) {
    const read = readAgentLink(facts, stepId);
    if (read.state === "ok") links.push({ stepId, link: read.link });
  }
  return links;
}

export function withAgentLink(
  facts: Record<string, unknown>,
  stepId: string,
  link: AgentLink,
): Record<string, unknown> {
  const all = facts[AGENT_LINK_FACT];
  const existing = typeof all === "object" && all !== null ? (all as Record<string, unknown>) : {};
  return { ...facts, [AGENT_LINK_FACT]: { ...existing, [stepId]: link } };
}

export function dropAgentLink(
  facts: Record<string, unknown>,
  stepId: string,
): Record<string, unknown> {
  const all = facts[AGENT_LINK_FACT];
  if (typeof all !== "object" || all === null) return facts;
  const { [stepId]: _removed, ...rest } = all as Record<string, unknown>;
  if (Object.keys(rest).length === 0) {
    const { [AGENT_LINK_FACT]: _gone, ...withoutKey } = facts;
    return withoutKey;
  }
  return { ...facts, [AGENT_LINK_FACT]: rest };
}

export function isTerminalAgentChildStatus(status: AgentStepChild["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "approved" ||
    status === "rejected" ||
    status === "missing"
  );
}

export type AgentChildOutcomeCode =
  | "completed"
  | "agent_failed"
  | "agent_cancelled"
  | "agent_timeout"
  | "agent_approval_rejected"
  | "agent_approval_timeout"
  | "agent_budget_exhausted"
  | "agent_killed"
  | "agent_rejected"
  | "agent_max_steps"
  | "agent_action_ceiling";

export interface AgentChildOutcome {
  code: AgentChildOutcomeCode;
  reason: string;
  /** Policy words that turn into a `continueOnDenial` outcome rather than a failure. */
  denial?: "denied" | "timed_out";
}

/**
 * Map the child's typed terminal outcome to the parent's outcome (D-6). No free-text error
 * classification: the child stores `__agentOutcome` on its task output; kill-switch and structured
 * stop reasons are the only fallbacks for rows written before that field existed.
 */
export function classifyAgentChildOutcome(child: AgentStepChild): AgentChildOutcome {
  const reason =
    child.outcome?.reason?.trim() || child.error?.trim() || "the agent run ended without a reason";
  if (child.killSwitch) return { code: "agent_killed", reason };
  const outcome = child.outcome;
  if (outcome) {
    switch (outcome.code) {
      case "completed":
        return { code: "completed", reason: "" };
      case "approval_rejected":
        return { code: "agent_approval_rejected", reason, denial: "denied" };
      case "approval_timeout":
        return { code: "agent_approval_timeout", reason, denial: "timed_out" };
      case "cancelled":
        return { code: "agent_cancelled", reason };
      case "timeout":
        return { code: "agent_timeout", reason, denial: "timed_out" };
      case "budget_exhausted":
        return { code: "agent_budget_exhausted", reason };
      case "killed":
        return { code: "agent_killed", reason };
      case "max_steps":
        return { code: "agent_max_steps", reason };
      case "action_ceiling":
        return { code: "agent_action_ceiling", reason };
      default:
        return { code: "agent_failed", reason };
    }
  }
  if (child.status === "rejected") return { code: "agent_rejected", reason };
  // Structured stop reason for rows written before `__agentOutcome` existed.
  const stoppedReason =
    child.output && typeof child.output.stoppedReason === "string"
      ? child.output.stoppedReason
      : null;
  if (stoppedReason === "token_ceiling") {
    return { code: "agent_budget_exhausted", reason: "the child stopped at its token ceiling" };
  }
  if (stoppedReason === "denied") {
    return {
      code: "agent_approval_rejected",
      reason: "the child stopped on a denied tool",
      denial: "denied",
    };
  }
  if (stoppedReason === "max_steps") return { code: "agent_max_steps", reason };
  if (stoppedReason === "action_ceiling") return { code: "agent_action_ceiling", reason };
  if (stoppedReason === "error") return { code: "agent_failed", reason };
  if (child.status === "completed" || child.status === "approved") {
    return { code: "completed", reason: "" };
  }
  return { code: "agent_failed", reason };
}
