import {
  type AuthActor,
  actorHasPermission,
  allowProjectIdFallbackFromEnv,
  hasPermission,
  PERMISSIONS,
  type PermissionKey,
  type PermissionName,
  permissionsForServiceRoles,
  resolveAuthContextFromVerifiedPayload,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import type { Context } from "hono";
import { resolveAgentGrant } from "../../../kernel/auth/agent-grant-resolver";
import { verifyZitadelAgentToken } from "../../../kernel/auth/agent-jwt";
import { resolveAgentIdentity } from "../../../kernel/auth/agent-registry-resolver";
import { resolveAgentUserInfo } from "../../../kernel/auth/agent-userinfo";
import { cachedProjectRoles } from "../../../kernel/auth/service-authorizations";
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

/**
 * Which ZITADEL project holds the roles a machine token should be judged by.
 *
 * A tenant service account is granted on the tenant project; a **platform** service account
 * (`platform_operator`, `eval_operator`) is granted on the platform project. Resolving a platform token against
 * the tenant project found no roles and silently produced a permissionless actor, which is why ordinary platform
 * routes answered 403 while `requirePlatformOperator` worked.
 *
 * Pure on purpose: the org→project mapping is the part worth testing without a token or a network call.
 */
export function grantProjectIdForOrg(
  orgId: string | undefined,
  tenantProjectId: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const platformOrg = env.PLATFORM_ORG_ID?.trim();
  const platformProject = env.ZITADEL_PLATFORM_PROJECT_ID?.trim();
  if (orgId && platformOrg && orgId === platformOrg) {
    return platformProject ?? tenantProjectId;
  }
  return tenantProjectId;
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

  const projectId = zitadelProjectIdOrNull() ?? undefined;
  // Permissions come only from the signature-verified payload.
  let { permissions, verticalPermissions } = await resolveAuthContextFromVerifiedPayload(
    auth.userToken,
    auth.payload,
    {
      projectId,
      issuer: zitadelIssuer(),
      allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
    },
  );

  // Service accounts do not carry project roles in the token (ZITADEL behavior). If the token has no role-derived
  // permissions, resolve its grants for this org/project server-side. This is the same rule the platform guard uses.
  //
  // The project depends on which org the caller acts for: a platform service account holds its roles on the
  // *platform* project, not the tenant project. Resolving against the tenant project made every platform aggregate
  // token permissionless outside `requirePlatformOperator`, so ordinary platform routes (creating a release in the
  // platform org) answered 403.
  // A token that already carries a declared vertical role has role-derived permissions too; treating it as a
  // role-less service account would ask ZITADEL for grants that do not exist for a human user and could overwrite
  // the vertical permissions the token legitimately carried.
  if (permissions.length === 0 && verticalPermissions.length === 0 && projectId) {
    const orgId = getOrgId(c);
    const grantProjectId = grantProjectIdForOrg(orgId, projectId);
    if (orgId && grantProjectId) {
      try {
        const roleKeys = await cachedProjectRoles(
          listProjectAuthorizations,
          orgId,
          grantProjectId,
          auth.userId,
        );
        permissions = permissionsForServiceRoles(roleKeys);
        // The same role keys seed the vertical bundles: a service account holding a vertical role gets
        // exactly what the registered manifest grants it, not a hand-written second list.
        verticalPermissions = verticalPermissionsForRoleKeys(roleKeys);
      } catch (cause) {
        // Leave permissions empty; the route will return 403 rather than assume a role.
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
