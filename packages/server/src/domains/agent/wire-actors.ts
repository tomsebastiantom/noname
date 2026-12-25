import type { AgentActorDto } from "@noname/contracts";
import { unresolvedAgentActor } from "@noname/contracts";
import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import { type AgentActorViewer, resolveAgentActors } from "./actor-identity";
import type { AgentApprovalItemDTO, AgentApprovalRequestDTO, TaskAuditRecord } from "./ports";

/**
 * Wire projections for actors on agent surfaces.
 *
 * Internal rows keep the stable actor id for authorization/audit. Before a payload crosses the HTTP
 * boundary every actor is projected to `{ userId, displayName, email }`; non-human actors have no
 * user-directory row and stay unresolved (their label falls back to neutral UI copy, never the id).
 */
export type WireTaskAudit = {
  actorType: TaskAuditRecord["actorType"];
  actor: AgentActorDto;
  at: Date;
};

export function auditActorIds(records: readonly (TaskAuditRecord | null | undefined)[]): string[] {
  return records
    .filter(
      (record): record is TaskAuditRecord =>
        record !== null && record !== undefined && record.actorType === "human",
    )
    .map((record) => record.actorId);
}

export async function resolveAuditActors(
  identity: UserIdentityResolver,
  orgId: string,
  records: readonly (TaskAuditRecord | null | undefined)[],
  viewer: AgentActorViewer,
): Promise<Map<string, AgentActorDto>> {
  return resolveAgentActors(identity, orgId, auditActorIds(records), viewer);
}

export function wireAudit(
  record: TaskAuditRecord | null | undefined,
  actors: ReadonlyMap<string, AgentActorDto>,
): WireTaskAudit | null {
  if (!record) return null;
  const actor =
    record.actorType === "human"
      ? (actors.get(record.actorId) ?? unresolvedAgentActor(record.actorId))
      : unresolvedAgentActor(record.actorId);
  return { actorType: record.actorType, actor, at: record.at };
}

type WireApprovalItem = Omit<AgentApprovalItemDTO, "decidedBy"> & {
  decidedBy: AgentActorDto | null;
};

export type ProjectedApprovalRequestDto<T extends AgentApprovalRequestDTO> = Omit<T, "items"> & {
  items: WireApprovalItem[];
};

/** Project every decidedBy id in the batch with one directory lookup, preserving the viewer's gate. */
export async function wireApprovalRequests<T extends AgentApprovalRequestDTO>(
  requests: readonly T[],
  orgId: string,
  identity: UserIdentityResolver,
  viewer: AgentActorViewer,
): Promise<ProjectedApprovalRequestDto<T>[]> {
  const decidedIds = requests.flatMap((request) =>
    request.items
      .map((item) => item.decidedBy)
      .filter((id): id is string => id !== null && id.length > 0),
  );
  const actors = await resolveAgentActors(identity, orgId, decidedIds, viewer);
  return requests.map((request) => ({
    ...request,
    items: request.items.map((item) => ({
      ...item,
      decidedBy: item.decidedBy
        ? (actors.get(item.decidedBy) ?? unresolvedAgentActor(item.decidedBy))
        : null,
    })),
  }));
}
