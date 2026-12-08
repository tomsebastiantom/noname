import type { PermissionName } from "@noname/auth";
import { WORKFLOW_TOKEN_ERROR_CODES, type WorkflowTokenScope } from "@noname/contracts/workflows";
import type { Context } from "hono";
import { error } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { bearerToken, requireActorPermission } from "../../auth/http/middleware";
import { WORKFLOW_DEFINE_CAPABILITY, WORKFLOW_READ_CAPABILITY } from "../lifecycle";
import { isWorkflowToken } from "../token";
import { WORKFLOW_TOKEN_STORE_UNAVAILABLE, type WorkflowTokenService } from "../token-service";

/**
 * Two credential kinds, one route table.
 *
 * The external API is **the same routes** the admin uses (A3 §1: "reuse the existing routes where they exist"),
 * so the difference between a browser and a machine cannot be a second surface that drifts from the first. It is
 * one function choosing how the caller proved who it is:
 *
 * - **session (JWT)** — `machines:read` to read; `machines:define` to write, where *write* is three different promises:
 *   authoring a draft (`drafter`, an agent may do it), changing the lifecycle (`writer`, human only), and starting,
 *   resuming or cancelling a run (`writer`, human only). The capability names come from the domain's lifecycle table
 *   (`lifecycle.ts`) rather than from this file, so "who may publish" has one declaration;
 * - **workflow token** (`nnwf_…`) — `token.ts` + `token-service.ts` decide; the credential carries its tenant, its
 *   one workflow and its verbs, so the route gets an org and a workflow to compare against instead of a permission.
 *
 * The prefix is checked **before** any session verification. A `nnwf_` value is never offered to the IdP, and a
 * JWT is never offered to the workflow-token verifier — so neither parser is ever fed the other's format, and an
 * attacker cannot make the server try both.
 */

export type WorkflowCaller =
  | {
      kind: "human";
      orgId: string;
      userId: string;
      /** Kernel and vertical permissions, as the actor guard resolved them. */
      permissions: PermissionName[];
    }
  | {
      kind: "token";
      orgId: string;
      /** The single workflow this credential may act on. */
      workflow: string;
      tokenId: string;
      scopes: WorkflowTokenScope[];
    };

/**
 * What a **session** caller must hold, and whether it must be a person:
 *
 * - `reader` — `machines:read`, any actor type (a service reads the tenant's runs today);
 * - `drafter` — `machines:define`, any actor type: writing a **draft** runs nothing, and the epic's governance model
 *   says an agent proposes the version a person publishes (EPIC-WORKFLOW-ENGINE 005 "agent drafts"). Refusing agents
 *   here made the agent-draft half of that model unrepresentable;
 * - `writer` — `machines:define` + a human: publish, retire, start, resume, cancel. An agent holding the same
 *   permission is not an accountable actor for a transition that changes what every new run executes.
 */
export type WorkflowSessionMode = "reader" | "drafter" | "writer";

export interface WorkflowCallerOptions {
  /** What a **session** caller must hold — see {@link WorkflowSessionMode}. */
  session: WorkflowSessionMode;
  /** What a **token** caller must hold. `null` means the route is not token-authorizable at all. */
  scope: WorkflowTokenScope | null;
  tokens?: WorkflowTokenService;
}

/**
 * The refusal for a credential that is valid but may not use *this* route.
 *
 * Deliberately not a token error code: the token error vocabulary is about what a workflow credential may do to
 * its own workflow, and "mint another token" is not on that list at all.
 */
const TOKEN_CANNOT_USE_ROUTE = {
  message: "A workflow token cannot use this route",
  code: "FORBIDDEN",
} as const;

export async function resolveWorkflowCaller(
  c: Context,
  options: WorkflowCallerOptions,
): Promise<WorkflowCaller | Response> {
  const credential = bearerToken(c) ?? "";

  if (isWorkflowToken(credential)) {
    if (options.scope === null) {
      return error(c, TOKEN_CANNOT_USE_ROUTE.message, 403, TOKEN_CANNOT_USE_ROUTE.code);
    }
    return resolveTokenCaller(c, credential, options.scope, options.tokens);
  }

  const required =
    options.session === "reader" ? WORKFLOW_READ_CAPABILITY : WORKFLOW_DEFINE_CAPABILITY;
  const auth = await requireActorPermission(c, required);
  if (auth instanceof Response) return auth;
  // A run is started by a person: an agent or a service principal is a drafter in the kernel sense but must not start a
  // tenant process (its own token cannot hold `machines:define` today; the explicit check is what makes that a rule
  // rather than a coincidence of the grant table). Authoring a draft (`drafter`) deliberately does not take this branch.
  if (options.session === "writer" && auth.type !== "human") {
    return error(c, "Forbidden", 403, "FORBIDDEN");
  }
  const orgId = getOrgId(c);
  if (!orgId) return error(c, "org id required", 400, "BAD_REQUEST");
  return {
    kind: "human",
    orgId,
    // The actor id is only *used* by the writer arm (a run's actor and a token's `createdBy`), and a writer is a
    // human by the check above; the other arms still get a stable id rather than an empty string.
    userId:
      auth.type === "human" ? auth.userId : auth.type === "agent" ? auth.agentSlug : auth.serviceId,
    permissions: [...auth.permissions, ...(auth.verticalPermissions ?? [])],
  };
}

async function resolveTokenCaller(
  c: Context,
  credential: string,
  scope: WorkflowTokenScope,
  tokens: WorkflowTokenService | undefined,
): Promise<WorkflowCaller | Response> {
  // Fail closed: without a store the revocation check cannot run, and "verified but not checked for revocation" is
  // exactly the property a scoped credential exists to avoid.
  if (!tokens) {
    return error(
      c,
      WORKFLOW_TOKEN_STORE_UNAVAILABLE.message,
      503,
      WORKFLOW_TOKEN_STORE_UNAVAILABLE.code,
    );
  }
  const authorized = await tokens.authorize(credential, {
    scope,
    // The edge's HMAC organisation, when the request came through the edge. Absent in-process.
    claimedOrgId: getOrgId(c) || null,
  });
  if (!authorized.ok) return error(c, authorized.message, authorized.status, authorized.code);
  return {
    kind: "token",
    orgId: authorized.claims.orgId,
    workflow: authorized.claims.workflow,
    tokenId: authorized.claims.id,
    scopes: authorized.claims.scopes,
  };
}

/**
 * Refuse a token caller on a route that is session-only (publishing a definition, minting or revoking a token).
 *
 * Called after {@link resolveWorkflowCaller} returned a caller, so the route keeps the session checks it already
 * had and only *adds* the token refusal. Returns a Response to return, or null when the caller is a human.
 */
export function denyTokenCaller(c: Context, caller: WorkflowCaller): Response | null {
  return caller.kind === "token"
    ? error(c, TOKEN_CANNOT_USE_ROUTE.message, 403, TOKEN_CANNOT_USE_ROUTE.code)
    : null;
}

/** The codes every token refusal is drawn from — exported so a test can assert the set is closed. */
export const WORKFLOW_TOKEN_REFUSAL_CODES = WORKFLOW_TOKEN_ERROR_CODES;
