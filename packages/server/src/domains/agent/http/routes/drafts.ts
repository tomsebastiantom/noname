import { hasPermission, PERMISSIONS, type PermissionKey, writeAuditFromActor } from "@noname/auth";
import {
  AGENT_CATALOGUE,
  AGENT_DRAFT_KINDS,
  agentDraftDtoSchema,
  agentDraftListQuerySchema,
  agentRouteTable,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireAuthenticatedActor, requireHumanPermission } from "../../../auth/http/middleware";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftFilters } from "../../draft/ports";
import type { AgentDraftService } from "../../draft/service";
import {
  AGENT_DRAFTS_CURSOR_KIND,
  type AgentListPageQuery,
  agentCursorCodec,
  agentDraftsFingerprint,
  assertAgentListCursorPosition,
} from "../../pagination";
import type { AgentTaskStorage } from "../../ports";
import { canReviewAgentDraft, isStoreAgentAdmin } from "../../task-review-guard";
import { wireDraft, wireDrafts } from "../../wire-drafts";

export type DraftRouteAuth = {
  userId: string;
  permissions: PermissionKey[];
};

/**
 * Reading a draft is a review act, not a write: any permission that lets a person act on some draft kind is enough
 * to read the review surface. Apply then re-checks the kind's own permission (the human route's key), so a
 * runtime-only reviewer can review runtime without holding a content key.
 */
const DRAFT_READ_PERMISSIONS: readonly PermissionKey[] = [
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.RUNTIME_READ,
  PERMISSIONS.RUNTIME_DEFINE,
  PERMISSIONS.TENANT_MANAGE,
  PERMISSIONS.AGENT_MANAGE,
];

export async function requireDraftAccess(c: Context): Promise<DraftRouteAuth | Response> {
  const actor = await requireAuthenticatedActor(c);
  if (actor instanceof Response) return actor;
  if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
  const allowed = DRAFT_READ_PERMISSIONS.some((permission) =>
    hasPermission(actor.permissions, permission),
  );
  if (!allowed) return c.json({ error: "Forbidden" }, 403);
  return { userId: actor.userId, permissions: actor.permissions };
}

export function auditFor(auth: DraftRouteAuth) {
  return writeAuditFromActor({
    type: "human",
    userId: auth.userId,
    permissions: auth.permissions,
  });
}

export function registerAgentDraftRoutes(
  routes: Hono,
  deps: {
    draftService: AgentDraftService;
    registryStorage: AgentRegistryStorage;
    /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
    cursorCodec?: CursorCodec;
    /** AR-AA1: single-draft terminal transitions also resolve an open run review request. */
    taskStorage?: Pick<AgentTaskStorage, "resolveReviewRequestsForRun">;
    /** Resolves human audit actors to display fields on every draft payload. */
    identity: UserIdentityResolver;
  },
): void {
  const { draftService, registryStorage } = deps;

  const resolveReviewIfTerminal = async (orgId: string, taskId: string | null): Promise<void> => {
    if (!deps.taskStorage || !taskId) return;
    try {
      const drafts = await draftService.listAllForTask(orgId, taskId);
      const terminal = drafts.every(
        (entry) => entry.status === "applied" || entry.status === "rejected",
      );
      if (terminal) await deps.taskStorage.resolveReviewRequestsForRun(orgId, taskId);
    } catch (cause) {
      noteSwallowed("agent.review.resolve-after-draft", cause);
    }
  };

  // The catalogue is the vocabulary F1 asks for: what an agent may propose, not a UI.
  routes.get("/catalogue", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    return ok(
      c,
      parseWire(
        agentRouteTable.catalogue.response,
        { agents: AGENT_CATALOGUE, draftKinds: [...AGENT_DRAFT_KINDS] },
        "agent catalogue",
      ),
    );
  });

  routes.get("/drafts", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsed = agentDraftListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent drafts query",
        issue?.message ?? "Invalid agent drafts query",
      );
    }
    const filters: AgentDraftFilters = {};
    if (parsed.data.status) filters.status = parsed.data.status;
    if (parsed.data.kind) filters.kind = parsed.data.kind;
    if (parsed.data.taskId) filters.taskId = parsed.data.taskId;
    // Same scoping as the task list: a writer sees the drafts of the agents they own, not every agent's work.
    if (!isStoreAgentAdmin(auth.permissions)) filters.ownerUserId = auth.userId;
    let pageRequest: AgentListPageQuery = { limit: parsed.data.limit, position: null };
    if (parsed.data.cursor !== undefined) {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_DRAFTS_CURSOR_KIND,
        fingerprint: agentDraftsFingerprint({
          ...(parsed.data.status ? { status: parsed.data.status } : {}),
          ...(parsed.data.kind ? { kind: parsed.data.kind } : {}),
          ...(parsed.data.taskId ? { taskId: parsed.data.taskId } : {}),
          ...(filters.ownerUserId ? { ownerUserId: filters.ownerUserId } : {}),
        }),
        defaultLimit: 50,
        maxLimit: 100,
      });
      pageRequest = {
        limit: request.limit,
        position:
          request.position === null ? null : assertAgentListCursorPosition(request.position),
      };
    }
    const page = await draftService.list(orgId, filters, pageRequest);
    return ok(
      c,
      parseWire(
        agentRouteTable.drafts.response,
        {
          ...page,
          items: await wireDrafts(page.items, orgId, deps.identity, auth),
        },
        "agent drafts",
      ),
    );
  });

  routes.get("/drafts/:id", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const draft = await draftService.get(orgId, c.req.param("id"));
    if (!draft) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentDraft(
      registryStorage,
      orgId,
      draft.registeredAgentId,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const reviewed = await draftService.review(orgId, draft.id);
    return ok(
      c,
      parseWire(
        agentRouteTable.draft.response,
        await wireDraft(reviewed, orgId, deps.identity, auth),
        "draft",
      ),
    );
  });

  routes.post("/drafts/:id/approve", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const draft = await draftService.get(orgId, c.req.param("id"));
    if (!draft) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentDraft(
      registryStorage,
      orgId,
      draft.registeredAgentId,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const approved = await draftService.approve(orgId, draft.id, auth, auditFor(auth));
    return ok(
      c,
      parseWire(
        agentRouteTable.approveDraft.response,
        await wireDraft(approved, orgId, deps.identity, auth),
        "draft",
      ),
    );
  });

  routes.post("/drafts/:id/apply", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const draft = await draftService.get(orgId, c.req.param("id"));
    if (!draft) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentDraft(
      registryStorage,
      orgId,
      draft.registeredAgentId,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);

    // The human route's own permission for this kind, checked dynamically rather than through a second table.
    const permission = draftService.permissionFor(draft.kind);
    if (!permission) {
      throw new ServiceUnavailableError(
        `Applying a ${draft.kind} draft is not wired on this deployment`,
        { kind: draft.kind },
      );
    }
    const permitted = await requireHumanPermission(c, permission);
    if (permitted instanceof Response) return permitted;

    const body = (await c.req.json().catch(() => ({}))) as {
      force?: unknown;
      forceReason?: unknown;
    };
    const force = body.force === true;
    const forceReason = typeof body.forceReason === "string" ? body.forceReason : undefined;
    const applied = await draftService.apply(orgId, draft.id, auth, auditFor(auth), {
      force,
      ...(forceReason ? { forceReason } : {}),
    });
    await resolveReviewIfTerminal(orgId, draft.taskId);
    return ok(
      c,
      parseWire(agentDraftDtoSchema, await wireDraft(applied, orgId, deps.identity, auth), "draft"),
    );
  });

  routes.post("/drafts/:id/reject", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const draft = await draftService.get(orgId, c.req.param("id"));
    if (!draft) return c.json({ error: "Not found" }, 404);
    const allowed = await canReviewAgentDraft(
      registryStorage,
      orgId,
      draft.registeredAgentId,
      auth.userId,
      auth.permissions,
    );
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown };
    const reason = typeof body.reason === "string" ? body.reason : undefined;
    const rejected = await draftService.reject(orgId, draft.id, auth, auditFor(auth), reason);
    await resolveReviewIfTerminal(orgId, draft.taskId);
    return ok(
      c,
      parseWire(
        agentDraftDtoSchema,
        await wireDraft(rejected, orgId, deps.identity, auth),
        "draft",
      ),
    );
  });
}
