import type { WriteAudit } from "@noname/auth";
import { type AgentActorGrant, parseActorGrant } from "./actor-grant";

export type { AgentActorGrant } from "./actor-grant";
export { parseActorGrant } from "./actor-grant";

export interface AgentRunContext {
  orgId: string;
  taskId: string;
  /**
   * The registered agent row, when the run belongs to one. A catalogue-typed workflow child
   * has no registration: its identity comes from `agentType` and the run-tree/grant rows.
   */
  registeredAgentId?: string;
  agentSlug: string;
  agentLabel?: string;
  onBehalfOf: string;
  targetLayoutDocumentId?: string;
  targetContentDocumentId?: string;
  targetFieldKey?: string;
  targetLocale?: string;
  /** The catalogue type of the run, when the registration has one (F4): selects the tool modules. */
  agentType?: string;
  /** What the person who started this run is allowed to read. Absent for an internal/scheduled run. */
  actorGrant?: AgentActorGrant;
}

/**
 * The actor id a run context writes and broadcasts with. A registered agent uses its row id; a
 * workflow child without a registration falls back to its catalogue slug/type, and finally to
 * the task id so an audit/broadcast still names a real run.
 */
export function runContextAgentIdentity(
  ctx: Pick<AgentRunContext, "registeredAgentId" | "agentSlug" | "agentType" | "taskId">,
): string {
  return ctx.registeredAgentId || ctx.agentSlug || ctx.agentType || ctx.taskId;
}

export interface TokenAccumulator {
  add(tokens: number): void;
  total(): number;
}

export function createTokenAccumulator(initial = 0): TokenAccumulator {
  let total = initial;
  return {
    add(tokens) {
      if (Number.isFinite(tokens) && tokens > 0) total += tokens;
    },
    total() {
      return total;
    },
  };
}

export function writeAuditFromRunContext(ctx: AgentRunContext): WriteAudit {
  return {
    actorType: "agent",
    actorId: runContextAgentIdentity(ctx),
    onBehalfOf: ctx.onBehalfOf,
    taskId: ctx.taskId,
  };
}

export function parseAgentRunContext(
  orgId: string,
  input: Record<string, unknown>,
): AgentRunContext | null {
  const taskId = typeof input.taskId === "string" ? input.taskId : null;
  const registeredAgentId =
    typeof input.registeredAgentId === "string" ? input.registeredAgentId : null;
  const rawAgentSlug = typeof input.agentSlug === "string" ? input.agentSlug : "";
  const agentLabel = typeof input.agentLabel === "string" ? input.agentLabel.trim() : undefined;
  const onBehalfOf = typeof input.onBehalfOf === "string" ? input.onBehalfOf : "";
  const targetLayoutDocumentId =
    typeof input.targetLayoutDocumentId === "string" ? input.targetLayoutDocumentId : undefined;
  const targetContentDocumentId =
    typeof input.targetContentDocumentId === "string" ? input.targetContentDocumentId : undefined;
  const targetFieldKey =
    typeof input.targetFieldKey === "string" ? input.targetFieldKey : undefined;
  const targetLocale = typeof input.targetLocale === "string" ? input.targetLocale : undefined;
  const agentType =
    typeof input.agentType === "string" && input.agentType.trim()
      ? input.agentType.trim()
      : undefined;
  const actorGrant = parseActorGrant(input.actorGrant);

  // A catalogue-typed workflow child has no registration row; its agentType is the identity that
  // selects the tool catalogue and supplies the slug fallback. A legacy run still needs the
  // registered agent id. One of the two must be present.
  if (!taskId || (!registeredAgentId && !agentType)) return null;
  const agentSlug = rawAgentSlug || (!registeredAgentId && agentType ? agentType : "");

  return {
    orgId,
    taskId,
    ...(registeredAgentId ? { registeredAgentId } : {}),
    agentSlug,
    ...(agentLabel ? { agentLabel } : {}),
    onBehalfOf,
    ...(targetLayoutDocumentId ? { targetLayoutDocumentId } : {}),
    ...(targetContentDocumentId ? { targetContentDocumentId } : {}),
    ...(targetFieldKey ? { targetFieldKey } : {}),
    ...(targetLocale ? { targetLocale } : {}),
    ...(agentType ? { agentType } : {}),
    ...(actorGrant ? { actorGrant } : {}),
  };
}
