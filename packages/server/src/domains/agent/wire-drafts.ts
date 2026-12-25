import type { UserIdentityResolver } from "../../kernel/auth/user-identity";
import type { AgentActorViewer } from "./actor-identity";
import type { AgentDraftDTO } from "./draft/ports";
import { resolveAuditActors, wireAudit } from "./wire-actors";

/**
 * Project every draft's human audit actors to display fields. A draft carries four audit records;
 * the unique actor ids are resolved once for the page.
 */
export async function wireDrafts(
  drafts: readonly AgentDraftDTO[],
  orgId: string,
  identity: UserIdentityResolver,
  viewer: AgentActorViewer,
): Promise<Record<string, unknown>[]> {
  const records = drafts.flatMap((draft) => [
    draft.createdBy,
    draft.approvedBy,
    draft.appliedBy,
    draft.rejectedBy,
  ]);
  const actors = await resolveAuditActors(identity, orgId, records, viewer);
  return drafts.map((draft) => ({
    ...draft,
    createdBy: wireAudit(draft.createdBy, actors),
    approvedBy: wireAudit(draft.approvedBy, actors),
    appliedBy: wireAudit(draft.appliedBy, actors),
    rejectedBy: wireAudit(draft.rejectedBy, actors),
  }));
}

export async function wireDraft(
  draft: AgentDraftDTO,
  orgId: string,
  identity: UserIdentityResolver,
  viewer: AgentActorViewer,
): Promise<Record<string, unknown>> {
  const [wired] = await wireDrafts([draft], orgId, identity, viewer);
  return wired ?? {};
}
