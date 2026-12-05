import { PERMISSIONS, type PermissionKey, writeAuditFromActor } from "@noname/auth";
import {
  AGENT_CATALOGUE,
  AGENT_DRAFT_KINDS,
  agentDraftDtoSchema,
  agentDraftKindSchema,
  agentDraftStatusSchema,
  agentRouteTable,
} from "@noname/contracts";
import type { Context, Hono } from "hono";
import { ServiceUnavailableError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { requireHumanPermission } from "../../../auth/http/middleware";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftFilters } from "../../draft/ports";
import type { AgentDraftService } from "../../draft/service";
import { canReviewAgentDraft, isStoreAgentAdmin } from "../../task-review-guard";

type DraftRouteAuth = {
  userId: string;
  userToken: string;
  permissions: PermissionKey[];
};

async function requireDraftAccess(c: Context): Promise<DraftRouteAuth | Response> {
  return requireHumanPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
}

function auditFor(auth: DraftRouteAuth) {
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
  },
): void {
  const { draftService, registryStorage } = deps;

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
    const query = c.req.query();
    const filters: AgentDraftFilters = {};
    if (query.status) {
      const status = agentDraftStatusSchema.safeParse(query.status);
      if (!status.success) throw new ValidationError("status", "unknown draft status");
      filters.status = status.data;
    }
    if (query.kind) {
      const kind = agentDraftKindSchema.safeParse(query.kind);
      if (!kind.success) throw new ValidationError("kind", "unknown draft kind");
      filters.kind = kind.data;
    }
    if (query.taskId?.trim()) filters.taskId = query.taskId.trim();
    if (query.limit) {
      const limit = Number.parseInt(query.limit, 10);
      if (!Number.isFinite(limit) || limit < 1) throw new ValidationError("limit", "invalid limit");
      filters.limit = Math.min(limit, 100);
    }
    // Same scoping as the task list: a writer sees the drafts of the agents they own, not every agent's work.
    if (!isStoreAgentAdmin(auth.permissions)) {
      const owned = (await registryStorage.list(getOrgId(c)))
        .filter((agent) => agent.ownerUserId === auth.userId)
        .map((agent) => agent.id);
      filters.registeredAgentIds = owned;
    }
    return ok(
      c,
      parseWire(
        agentRouteTable.drafts.response,
        await draftService.list(getOrgId(c), filters),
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
    return ok(
      c,
      parseWire(
        agentRouteTable.draft.response,
        await draftService.review(orgId, draft.id),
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
    return ok(c, parseWire(agentDraftDtoSchema, approved, "draft"));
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

    const body = await c.req.json().catch(() => ({}));
    const force =
      typeof (body as { force?: unknown }).force === "boolean"
        ? (body as { force: boolean }).force
        : false;
    const applied = await draftService.apply(orgId, draft.id, auth, auditFor(auth), { force });
    return ok(c, parseWire(agentDraftDtoSchema, applied, "draft"));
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
    const body = await c.req.json().catch(() => ({}));
    const reason =
      typeof (body as { reason?: unknown }).reason === "string"
        ? (body as { reason: string }).reason
        : undefined;
    const rejected = await draftService.reject(orgId, draft.id, auth, auditFor(auth), reason);
    return ok(c, parseWire(agentDraftDtoSchema, rejected, "draft"));
  });
}
