import { ADMIN_ROUTE_PERMISSIONS, matchesPermissionRule } from "@noname/auth";
import type { AgentActorDto } from "@noname/contracts";
import type { UserIdentity, UserIdentityResolver } from "../../kernel/auth/user-identity";

/**
 * Projects directory identities for agent surfaces.
 *
 * Routes carry the stable actor id in their audit/request rows; this helper adds the display fields
 * once so every surface (authority, review requests, reviewer queue, task audit) renders the same
 * `displayName → email → id` rule from `@noname/contracts`. The resolver caches by `(orgId, userId)`,
 * so a list uses one `resolveMany` call and single records reuse the same cache.
 */
export interface AgentActorViewer {
  userId: string;
  permissions: readonly string[];
}

/**
 * Directory emails follow the admin roster gate used by the agent registry; a person may always see
 * their own email. Display names stay visible to everyone who may read the run.
 */
export function viewerMaySeeActorEmail(viewer: AgentActorViewer, actorId: string): boolean {
  if (viewer.userId === actorId) return true;
  return matchesPermissionRule(ADMIN_ROUTE_PERMISSIONS.access, new Set(viewer.permissions));
}

function displayFor(
  identity: UserIdentity | null,
  actorId: string,
  viewer: AgentActorViewer,
): Pick<AgentActorDto, "displayName" | "email"> {
  return {
    displayName: identity?.displayName?.trim() || null,
    email: viewerMaySeeActorEmail(viewer, actorId) ? identity?.email?.trim() || null : null,
  };
}

/** One actor, keeping its stable id even when the directory has no row for it. */
export async function resolveAgentActor(
  identity: UserIdentityResolver,
  orgId: string,
  userId: string,
  viewer: AgentActorViewer,
): Promise<AgentActorDto> {
  const resolved = orgId ? await identity.resolve(orgId, userId) : null;
  return { userId, ...displayFor(resolved, userId, viewer) };
}

/**
 * A page's worth of actors, one `resolveMany` call for the unique ids. Every requested id has an
 * entry (with null display fields) so callers never fall back to a missing map value.
 */
export async function resolveAgentActors(
  identity: UserIdentityResolver,
  orgId: string,
  userIds: readonly string[],
  viewer: AgentActorViewer,
): Promise<Map<string, AgentActorDto>> {
  const unique = [...new Set(userIds.filter((id) => id.length > 0))];
  if (unique.length === 0) return new Map();
  const resolved = orgId ? await identity.resolveMany(orgId, unique) : {};
  return new Map(
    unique.map((userId) => [
      userId,
      { userId, ...displayFor(resolved[userId] ?? null, userId, viewer) },
    ]),
  );
}
