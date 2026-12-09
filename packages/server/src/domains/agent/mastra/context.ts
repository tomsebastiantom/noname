import type { PermissionKey, VerticalPermissionKey, WriteAudit } from "@noname/auth";

/**
 * The permissions of the person who started the run (F4 §5.4/§13 item 5).
 *
 * An agent read must be bounded by what its delegator could read themselves: otherwise registering a read-only agent
 * becomes a way to export a tenant's high-PII datasets through the agent route. Recorded at task creation from the
 * session (never from the client's body), and read by the shared read tools.
 */
export interface AgentActorGrant {
  permissions: PermissionKey[];
  verticalPermissions?: VerticalPermissionKey[];
}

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

/**
 * Read the delegator's grant out of the task input.
 *
 * Strings only, deduplicated, and both vocabularies kept apart: the task input is written by the route (not by the
 * client) and re-read by the worker, so this is a projection of stored data, not a trust boundary — but reading it
 * defensively still keeps a hand-written task row from inventing a permission of the wrong type.
 */
export function parseActorGrant(value: unknown): AgentActorGrant | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const permissions = stringList(record.permissions);
  const verticalPermissions = stringList(record.verticalPermissions);
  return {
    permissions: permissions as PermissionKey[],
    ...(verticalPermissions.length > 0
      ? { verticalPermissions: verticalPermissions as VerticalPermissionKey[] }
      : {}),
  };
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      ),
    ),
  ];
}
