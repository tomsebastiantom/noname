import { actorHasPermission, PERMISSIONS, type PermissionKey } from "@noname/auth";
import type { Context } from "hono";
import {
  type PlatformOperator,
  requireAuthenticatedActor,
  requirePlatformOperator,
} from "../../auth/http/middleware";

/**
 * Authorisation for the LLM HTTP surfaces (RFC-LLM §4).
 *
 * Naming follows `CONTEXT.md`: the org-facing surface is the **org** surface (the URL prefix
 * `/api/integrations/:orgId/llm/...` is the RFC's legacy path spelling; `tenant_settings` is the
 * legacy document name only).
 *
 * - Platform routes: `requirePlatformOperator` (platform org + `platform_operator` role) AND the
 *   platform-only `platform:llm_manage` permission — never org-grantable, never implied by an
 *   agent approval/reviewer permission.
 * - Org routes: `assertActingOrg` (in the route, before any read/write) plus the existing human
 *   permissions:
 *   - credentials/providers/models: `integrations:manage` (RFC §4);
 *   - policy/limits (write): the existing agent-policy administration permissions, which the old
 *     `AgentPolicyForm` capability granted as `any: [AUTH_MANAGE, AGENT_MANAGE]`; the old settings
 *     write route required `AUTH_MANAGE` and the budget surface is `AGENT_MANAGE`;
 *   - policy/effective/org-usage reads: any of those three management keys (the AI & LLM panel is
 *     an integrations-manage surface and shows effective policy/usage);
 *   - composer eligibility: anyone who may create/run an agent (`content:draft_write`, the agent
 *     task-create guard) or a manager previewing another member; the payload is actor-scoped and
 *     never exposes a platform credential id;
 *   - own usage: any authenticated human member, scoped to their own user id.
 *
 * Nothing here reads approvals, reviewer roles or draft-review grants as authority for keys or
 * limits.
 */
export const ORG_LLM_PERMISSIONS = {
  /** RFC §4: the org admin uses `integrations:manage` for providers, models and credentials. */
  credentials: [PERMISSIONS.INTEGRATIONS_MANAGE] as const,
  /** Policy/effective-policy/org-usage reads: any management key for the org. */
  readPolicy: [
    PERMISSIONS.INTEGRATIONS_MANAGE,
    PERMISSIONS.AGENT_MANAGE,
    PERMISSIONS.AUTH_MANAGE,
  ] as const,
  /** Policy writes: the existing agent-policy administration permissions. */
  writePolicy: [PERMISSIONS.AGENT_MANAGE, PERMISSIONS.AUTH_MANAGE] as const,
  /** Composer eligibility: may create agent runs, or manage the surface for a preview. */
  composer: [
    PERMISSIONS.CONTENT_DRAFT_WRITE,
    PERMISSIONS.AGENT_MANAGE,
    PERMISSIONS.INTEGRATIONS_MANAGE,
  ] as const,
} as const;

export type OrgLlmActor = {
  userId: string;
  /** Does this actor hold at least one of the given permissions? */
  hasAny: (allowed: readonly PermissionKey[]) => boolean;
};

/** Require an authenticated human holding at least one of `allowed`. Agents are refused. */
export async function requireOrgLlmActor(
  c: Context,
  allowed: readonly PermissionKey[],
): Promise<OrgLlmActor | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  const can = (permissions: readonly PermissionKey[]): boolean =>
    permissions.some((permission) => actorHasPermission(actor, permission));
  if (!can(allowed)) return c.json({ error: "Forbidden" }, 403);
  return { userId: actor.userId, hasAny: can };
}

/** Require any authenticated human in the acting org (no permission beyond membership). */
export async function requireOrgHuman(c: Context): Promise<{ userId: string } | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  return { userId: actor.userId };
}

/**
 * Platform operator guard: `requirePlatformOperator` first (401/403/503 as it decides), then
 * `platform:llm_manage`. The second check is deliberate: the role expansion always includes the
 * key today, and the route fails closed if a future role/expansion change drops it.
 */
export async function requireLlmOperator(c: Context): Promise<PlatformOperator | Response> {
  const operator = await requirePlatformOperator(c);
  if (operator instanceof Response) return operator;
  if (!operator.permissions.includes(PERMISSIONS.PLATFORM_LLM_MANAGE)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return operator;
}
