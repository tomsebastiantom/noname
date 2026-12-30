import { actorHasPermission, PERMISSIONS, type PermissionName } from "@noname/auth";
import type { Context } from "hono";
import { getOrgId } from "../../../platform/org";
import { requireAuthenticatedActor } from "../../auth/http/middleware";
import type { ObservabilityAccess } from "../read-ports";

/**
 * Human-only, org-scoped access to the observability read model.
 *
 * The read surfaces are for operators: an agent or service token is refused outright even when
 * its grant carries a read permission. The returned booleans are the caller's effective
 * permissions; every route and row builder uses them to decide which counts/payloads exist, so a
 * caller never receives a restricted count or a restricted id (the sections it cannot read are
 * simply absent).
 */
export async function resolveObservabilityAccess(
  c: Context,
  oneOf: readonly PermissionName[],
): Promise<{ orgId: string; access: ObservabilityAccess } | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  if (!oneOf.some((permission) => actorHasPermission(actor, permission))) {
    return c.json({ error: "Forbidden" }, 403);
  }
  const orgId = getOrgId(c);
  if (!orgId) return c.json({ error: "org id required" }, 400);
  return {
    orgId,
    access: {
      analytics: actorHasPermission(actor, PERMISSIONS.ANALYTICS_VIEW),
      replay: actorHasPermission(actor, PERMISSIONS.SESSION_REPLAY),
      traces: actorHasPermission(actor, PERMISSIONS.TRACES_VIEW),
    },
  };
}

export const SESSION_ANY_ACCESS: readonly PermissionName[] = [
  PERMISSIONS.ANALYTICS_VIEW,
  PERMISSIONS.SESSION_REPLAY,
];
export const ANALYTICS_VIEW_ONLY: readonly PermissionName[] = [PERMISSIONS.ANALYTICS_VIEW];
export const TRACES_VIEW_ONLY: readonly PermissionName[] = [PERMISSIONS.TRACES_VIEW];
