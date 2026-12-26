import {
  type AuthActor,
  actorHasPermission,
  allowProjectIdFallbackFromEnv,
  hasPermission,
  PERMISSIONS,
  type PermissionKey,
  type PermissionName,
  resolveAuthContextFromVerifiedPayload,
  tokenCarriesProjectRoleClaim,
} from "@noname/auth";
import type { Context } from "hono";
import { resolveAgentGrant } from "../../../kernel/auth/agent-grant-resolver";
import { verifyZitadelAgentToken } from "../../../kernel/auth/agent-jwt";
import { resolveAgentIdentity } from "../../../kernel/auth/agent-registry-resolver";
import { resolveAgentUserInfo } from "../../../kernel/auth/agent-userinfo";
import {
  permissionsForOriginGrantRoles,
  projectIdForActingOrg,
  resolveOriginRoleGrants,
} from "../../../kernel/auth/role-grants";
import { getOrgId, getUserId } from "../../../platform/org";
import { noteSwallowed } from "../../../platform/swallowed";
import { recordAgentTokenRejection } from "../../runtime/metrics";
import { zitadelAcceptableAudiences } from "../../runtime/zitadel-credentials";
import { zitadelIssuer } from "../../runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../runtime/zitadel-project-id";
import type { AuthSubject } from "../ports";
import { listProjectAuthorizations } from "../zitadel/authorizations";
import { resolveZitadelJwk } from "../zitadel/jwks";
import { resolveAccessToken } from "./token-source";
import { verifiedTokenPayload } from "./verified-token";

export { bearerToken, resolveAccessToken } from "./token-source";

export function authSubjectFromActor(actor: AuthActor): AuthSubject {
  if (actor.type === "agent") {
    return { type: "Agent", id: actor.agentSlug };
  }
  if (actor.type === "service") {
    // Keto has no Service namespace. Mapping a service principal to Agent keeps relation tuples valid
    // until a service namespace exists; runtime never reach document/collab authorization today.
    return { type: "Agent", id: actor.serviceId };
  }
  return { type: "User", id: actor.userId };
}

/**
 * Require a token whose signature, issuer, audience, and expiry verify.
 *
 * Identity comes from the edge-signed `x-user-id` when present, otherwise from
 * the verified `sub`. The unverified decode path is never a source of identity.
 */
export async function requireAuthenticatedUser(
  c: Context,
): Promise<{ userId: string; userToken: string; payload: Record<string, unknown> } | Response> {
  const userToken = resolveAccessToken(c);
  if (!userToken) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const payload = await verifiedTokenPayload(c, userToken);
  if (!payload) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  const userId = getUserId(c) || sub;
  if (!userId) {
    return c.json({ error: "Authentication required" }, 401);
  }
  return { userId, userToken, payload };
}

export async function requireAuthenticatedActor(
  c: Context,
): Promise<(AuthActor & { userToken: string }) | Response> {
  const token = resolveAccessToken(c);
  if (!token) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const agentAudiences = zitadelAcceptableAudiences();

  const agent = await verifyZitadelAgentToken(token, {
    issuer: zitadelIssuer(),
    audience: agentAudiences.length > 0 ? agentAudiences : undefined,
    resolveKey: resolveZitadelJwk,
    userInfo: resolveAgentUserInfo,
    clientId: process.env.ZITADEL_AGENT_CLIENT_ID?.trim() || undefined,
    maxLifetimeSeconds: Number(process.env.AGENT_TOKEN_MAX_LIFETIME_SECONDS ?? 43_200),
  });
  if (agent) {
    const orgId = getOrgId(c);
    if (!orgId || agent.orgId !== orgId) {
      recordAgentTokenRejection("org_mismatch");
      return c.json({ error: "Forbidden" }, 403);
    }

    // A machine token is only an agent if it maps to a live registered agent. The grant row additionally binds
    // the token to the agent and to the exact subject it was minted for, so an orphaned machine key (or a token
    // replayed for a different user) cannot act — while an admin minting for another user's agent still works.
    const registered = await resolveAgentIdentity(orgId, agent.agentUserId);
    if (!registered) {
      recordAgentTokenRejection("unregistered");
      return c.json({ error: "Forbidden" }, 403);
    }

    // Downscoping: the token may only use the permissions recorded at mint time, and that record must belong
    // to this agent and subject. Without a grant row the token is not a token this API minted.
    const grant = await resolveAgentGrant(orgId, agent.jti);
    if (!grant) {
      recordAgentTokenRejection("no_grant");
      return c.json({ error: "Forbidden" }, 403);
    }
    if (grant.agentId !== registered.id) {
      recordAgentTokenRejection("agent_mismatch");
      return c.json({ error: "Forbidden" }, 403);
    }
    if (grant.subjectUserId !== agent.onBehalfOf) {
      recordAgentTokenRejection("subject_mismatch");
      return c.json({ error: "Forbidden" }, 403);
    }

    // Expiry is the API's own lifetime (shorter than the IdP's JWT). Say so explicitly: a 403 here would look
    // like a permission problem, and a long-running agent needs to know it should re-mint.
    if (grant.expiresAt.getTime() <= Date.now()) {
      recordAgentTokenRejection("expired");
      return c.json({ error: "Agent token expired", code: "AGENT_TOKEN_EXPIRED" }, 401);
    }

    const granted = new Set(grant.permissions);
    const permissions = agent.permissions.filter((permission) => granted.has(permission));
    if (permissions.length === 0) {
      recordAgentTokenRejection("no_permissions");
      return c.json({ error: "Forbidden" }, 403);
    }

    return {
      type: "agent",
      agentId: registered.id,
      agentSlug: registered.slug,
      onBehalfOf: agent.onBehalfOf,
      orgId: agent.orgId,
      permissions,
      userToken: token,
    };
  }

  // An `act` claim is an agent token by definition. If agent verification failed, it must not fall through to
  // the human path, where its `sub` would be accepted as the user.
  const verifiedPayload = await verifiedTokenPayload(c);
  if (verifiedPayload?.act) {
    return c.json({ error: "Forbidden" }, 403);
  }

  const auth = await requireAuthenticatedUser(c);
  if (auth instanceof Response) return auth;

  const actingOrgId = getOrgId(c);
  const projectId = projectIdForActingOrg(actingOrgId, zitadelProjectIdOrNull() ?? undefined);
  const allowProjectIdFallback = allowProjectIdFallbackFromEnv(process.env);
  // Permissions come only from the signature-verified payload, filtered to the acting org (D-005).
  let { permissions, verticalPermissions } = await resolveAuthContextFromVerifiedPayload(
    auth.userToken,
    auth.payload,
    {
      projectId,
      actingOrgId,
      issuer: zitadelIssuer(),
      allowProjectIdFallback,
    },
  );

  const tokenCarriesRoleClaim = tokenCarriesProjectRoleClaim(auth.payload, {
    projectId,
    allowProjectIdFallback,
  });
  const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
  const actingInPlatformOrg = Boolean(platformOrgId && actingOrgId === platformOrgId);

  // A human acting in the platform org may hold a platform-project service grant such as
  // `platform_operator`, which is deliberately not a `PLATFORM_ROLES` staff key. Token expansion
  // drops it, so the platform org always resolves its project grants at the origin — the same
  // authority, project (`projectIdForActingOrg` → `ZITADEL_PLATFORM_PROJECT_ID`) and expansion as
  // `requirePlatformOperator` — and unions them with the token's permissions. This is limited to
  // the platform org: a tenant request never reads or expands a platform grant (D-005). A lookup
  // failure leaves the grant family empty (fail closed).
  if (actingInPlatformOrg) {
    if (projectId) {
      try {
        const platformRoleKeys = await resolveOriginRoleGrants(
          { listProjectAuthorizations },
          { orgId: actingOrgId, projectId, subjectId: auth.userId },
        );
        const platformGrants = permissionsForOriginGrantRoles(platformRoleKeys);
        permissions = [...new Set([...permissions, ...platformGrants.permissions])];
        verticalPermissions = [
          ...new Set([...verticalPermissions, ...platformGrants.verticalPermissions]),
        ];
      } catch (cause) {
        noteSwallowed("auth.permission-lookup", cause);
      }
    }
  } else {
    // Service accounts do not carry project roles in the token (ZITADEL behavior), so a role-less
    // subject's grants are resolved server-side by the one origin-authoritative resolver (D-004).
    // "Role-less" means the token carries **no project-role claim at all** — not merely that none of
    // its roles survived the acting-org filter. A human with an org-A grant acting in org B has a
    // role claim; it resolves to no permission here, and asking ZITADEL would be a live read for a
    // cross-org token. A lookup failure leaves the grant family empty — the route answers 403 rather
    // than assuming a role.
    if (
      permissions.length === 0 &&
      verticalPermissions.length === 0 &&
      !tokenCarriesRoleClaim &&
      projectId &&
      actingOrgId
    ) {
      try {
        const roleKeys = await resolveOriginRoleGrants(
          { listProjectAuthorizations },
          { orgId: actingOrgId, projectId, subjectId: auth.userId },
        );
        const expanded = permissionsForOriginGrantRoles(roleKeys);
        permissions = expanded.permissions;
        verticalPermissions = expanded.verticalPermissions;
      } catch (cause) {
        noteSwallowed("auth.permission-lookup", cause);
      }
    }
  }

  return {
    type: "human",
    userId: auth.userId,
    permissions,
    verticalPermissions,
    userToken: auth.userToken,
  };
}

export async function requireActorPermission(
  c: Context,
  permission: PermissionName,
): Promise<(AuthActor & { userToken: string }) | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (!actorHasPermission(actor, permission)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return actor;
}

/** @deprecated Prefer requireActorPermission for routes that agents may call. */
export async function requirePermission(
  c: Context,
  permission: PermissionName,
): Promise<{ userId: string; userToken: string; permissions: PermissionKey[] } | Response> {
  const actor = await requireActorPermission(c, permission);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") {
    return c.json({ error: "Forbidden" }, 403);
  }
  return { userId: actor.userId, userToken: actor.userToken, permissions: actor.permissions };
}

export async function requireHumanPermission(
  c: Context,
  permission: PermissionName,
): Promise<{ userId: string; userToken: string; permissions: PermissionKey[] } | Response> {
  return requirePermission(c, permission);
}

export function isStoreAdmin(permissions: Iterable<PermissionKey>): boolean {
  return hasPermission(permissions, PERMISSIONS.AUTH_MANAGE);
}
