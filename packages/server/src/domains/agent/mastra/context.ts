import type { WriteAudit } from "@noname/auth";
import { type AgentActorGrant, parseActorGrant } from "../actor-grant";

export type { AgentActorGrant } from "../actor-grant";
export { parseActorGrant } from "../actor-grant";

export interface AgentRunContext {
  orgId: string;
  taskId: string;
  registeredAgentId: string;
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
    actorId: ctx.registeredAgentId,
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
  const agentSlug = typeof input.agentSlug === "string" ? input.agentSlug : "";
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

  if (!taskId || !registeredAgentId) return null;

  return {
    orgId,
    taskId,
    registeredAgentId,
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
