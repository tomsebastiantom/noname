import { actorHasPermission, type PermissionName } from "@noname/auth";
import { WORKFLOW_TOKEN_ERROR_CODES, type WorkflowTokenScope } from "@noname/contracts/workflows";
import type { Context } from "hono";
import { error } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import {
  bearerToken,
  requireActorPermission,
  requireAuthenticatedActor,
} from "../../auth/http/middleware";
import {
  WORKFLOW_DEFINE_CAPABILITY,
  WORKFLOW_DRAFT_CAPABILITY,
  WORKFLOW_READ_CAPABILITY,
  type WorkflowActor,
} from "../lifecycle";
import { isWorkflowToken } from "../token";
import { WORKFLOW_TOKEN_STORE_UNAVAILABLE, type WorkflowTokenService } from "../token-service";

/**
 * Two credential kinds, one route table.
 *
 * The external API is **the same routes** the admin uses (A3 §1: "reuse the existing routes where they exist"),
 * so the difference between a browser and an aggregate cannot be a second surface that drifts from the first. It is
 * one function choosing how the caller proved who it is:
 *
 * - **session (JWT)** — `runtime:read` to read runs; `workflows:draft` to author (create / save a draft; humans and
 *   agents); `runtime:define` + a human identity to publish, retire, start, resume or cancel. The capability names come
 *   from the domain's lifecycle table (`lifecycle.ts`) rather than from this file, so "who may publish" has one
 *   declaration — and the service enforces the same table again, because an in-process caller never crosses this edge;
 * - **workflow token** (`nnwf_…`) — `token.ts` + `token-service.ts` decide; the credential carries its tenant, its
 *   one workflow and its verbs, so the route gets an org and a workflow to compare against instead of a permission.
 *
 * The prefix is checked **before** any session verification. A `nnwf_` value is never offered to the IdP, and a
 * JWT is never offered to the workflow-token verifier — so neither parser is ever fed the other's format, and an
 * attacker cannot make the server try both.
 */

export type WorkflowCaller =
  | {
      /**
       * `session`, not `human`: this arm is "a signed-in principal", and a **service account** resolves here too
       * (`guards.ts:221-227`). The *actor* below carries the human/agent distinction the transitions care about.
       */
      kind: "session";
      orgId: string;
      userId: string;
      /**
       * Who is acting, for the domain's own gate (`mayPerform`, RFC-WORKFLOW-005 §D5). `"human"` here means **not an agent
       * identity**: a service account resolves through the kernel's human arm (`guards.ts:221-227`), and the kernel's grain
       * is that the capability is checked rather than the principal's kind beyond agentness.
       */
      actor: WorkflowActor;
      /** Kernel and vertical permissions, as the actor guard resolved them. */
      permissions: PermissionName[];
    }
  | {
      kind: "token";
      orgId: string;
      /** The single workflow this credential may act on. */
      workflowId: string;
      tokenId: string;
      scopes: WorkflowTokenScope[];
      /** A token is a credential, not a person: the domain's transitions see `kind: "workflow-token"`. */
      actor: WorkflowActor;
    };

/**
 * What a **session** caller must hold, and whether it must be a person:
 *
 * - `reader` — `runtime:read`, any actor type (a service reads the tenant's runs today);
 * - `definition-reader` — a workflow **drafter** (`workflows:draft`) or a runtime reader (`runtime:read`) may read the
 *   workflow list and definitions. A drafter needs this to open the editor; it does not grant run or token reads;
 * - `drafter` — `workflows:draft`, human or agent: create a workflow and save its working draft. A draft runs nothing
 *   and edits nothing published, so an agent is accountable for its own proposal here (RFC-WORKFLOW-005 §D7, D-019);
 * - `writer` — `runtime:define` + a human: publish, retire, start, resume, cancel, deliver events and manage tokens.
 *   An agent holding `runtime:define` is refused here (it never can in production; see `actors.ts`), and the service
 *   repeats the publishing/retiring/starting rule through `mayPerform`.
 */
export type WorkflowSessionMode = "reader" | "definition-reader" | "drafter" | "writer";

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

  // The definition list/read is the one route a drafter may read without `runtime:read`: the editor has to load the
  // workflow it is drafting. The guard is asked once, then the single shared vocabulary decides.
  const auth =
    options.session === "definition-reader"
      ? await requireAuthenticatedActor(c)
      : await requireActorPermission(
          c,
          options.session === "reader"
            ? WORKFLOW_READ_CAPABILITY
            : options.session === "drafter"
              ? WORKFLOW_DRAFT_CAPABILITY
              : WORKFLOW_DEFINE_CAPABILITY,
        );
  if (auth instanceof Response) return auth;
  if (
    options.session === "definition-reader" &&
    !actorHasPermission(auth, WORKFLOW_READ_CAPABILITY) &&
    !actorHasPermission(auth, WORKFLOW_DRAFT_CAPABILITY)
  ) {
    return error(c, "Forbidden", 403, "FORBIDDEN");
  }
  // Publishing, retiring and starting are human acts, so an **agent** identity is refused here even when the guard
  // would hand it `runtime:define`. The check is explicit rather than implied by the grant table: an agent grant is
  // intersected with `AGENT_ALLOWED_PERMISSIONS` (`packages/auth/src/actors.ts`), which holds no `runtime:define`, and
  // the service repeats the rule in `mayPerform` for callers that never cross this edge (RFC-005 §D5).
  if (options.session === "writer" && auth.type !== "human") {
    return error(c, "Forbidden", 403, "FORBIDDEN");
  }
  const orgId = getOrgId(c);
  if (!orgId) return error(c, "org id required", 400, "BAD_REQUEST");
  // A service principal is *not* an agent identity: it arrives through the kernel's human arm (`requireActorPermission`
  // resolves machine tokens there, `guards.ts:221-227`), so it is admitted wherever a human is — which is the kernel's
  // existing grain. Only `type: "agent"` maps to the agent kind.
  const actorKind = auth.type === "agent" ? "agent" : "human";
  return {
    kind: "session",
    orgId,
    // The actor id is only *used* by the writer arm (a run's actor and a token's `createdBy`), and a writer is a
    // human by the check above; the other arms still get a stable id rather than an empty string.
    userId:
      auth.type === "human" ? auth.userId : auth.type === "agent" ? auth.agentSlug : auth.serviceId,
    actor: {
      kind: actorKind,
      id:
        auth.type === "human"
          ? auth.userId
          : auth.type === "agent"
            ? auth.agentSlug
            : auth.serviceId,
      // Attribution only: the agent's own id is `id`, and this is the verified person it acted for. The transition
      // gate still looks at `kind`, never at this field.
      ...(auth.type === "agent" ? { onBehalfOf: auth.onBehalfOf } : {}),
    },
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
    workflowId: authorized.claims.workflowId,
    tokenId: authorized.claims.id,
    scopes: authorized.claims.scopes,
    actor: { kind: "workflow-token", id: authorized.claims.id },
  };
}

/**
 * Refuse a token caller on a route that is session-only (publishing a definition, minting or revoking a token).
 *
 * Called after {@link resolveWorkflowCaller} returned a caller, so the route keeps the session checks it already
 * had and only *adds* the token refusal. Returns a Response to return, or null when the caller is a session (a human
 * or a service account).
 */
export function denyTokenCaller(c: Context, caller: WorkflowCaller): Response | null {
  return caller.kind === "token"
    ? error(c, TOKEN_CANNOT_USE_ROUTE.message, 403, TOKEN_CANNOT_USE_ROUTE.code)
    : null;
}

/** The codes every token refusal is drawn from — exported so a test can assert the set is closed. */
export const WORKFLOW_TOKEN_REFUSAL_CODES = WORKFLOW_TOKEN_ERROR_CODES;
