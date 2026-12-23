import { hasPermission, PERMISSIONS, type PermissionName } from "@noname/auth";
import { agentRouteTable } from "@noname/contracts";
import type { Hono } from "hono";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import type { AgentDraftService } from "../../draft/service";
import { type AgentPagePublisher, selectAgentPageDrafts } from "../../page-publish";
import type { AgentService } from "../../ports";
import { canReviewAgentTask } from "../../task-review-guard";
import { auditFor, requireDraftAccess } from "./drafts";

export interface AgentPagePublishRouteDeps {
  service: AgentService;
  registryStorage: AgentRegistryStorage;
  draftService: AgentDraftService;
  pagePublisher: AgentPagePublisher;
  audit?: (input: {
    orgId: string;
    action: string;
    actorType: "human" | "agent" | "service";
    subjectType: string;
    subjectId: string;
    actorId?: string;
    reason?: string;
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<unknown>;
}

/**
 * One-action publication of a page-building run's applied drafts. The agent stays propose-only: this
 * route is the human review gate's publish switch, and it never runs for an unreviewed or non-page run.
 */
export function registerAgentPagePublishRoutes(
  routes: Hono,
  deps: AgentPagePublishRouteDeps,
): void {
  routes.post("/runs/:runId/publish-page", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await deps.service.get(orgId, c.req.param("runId"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const reviewer = await canReviewAgentTask(
      deps.registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!reviewer) {
      throw new DomainError("Publishing a page requires the review gate", "FORBIDDEN", 403);
    }

    const page = await deps.draftService.list(
      orgId,
      { taskId: task.id },
      { limit: 100, position: null },
    );
    const selection = selectAgentPageDrafts(page.items);
    if (!selection.ok) throw new ValidationError("pageDrafts", selection.reason);
    const required: PermissionName[] = [
      PERMISSIONS.PAGE_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_PUBLISH,
      ...(selection.content ? [PERMISSIONS.CONTENT_PUBLISH] : []),
    ];
    for (const permission of required) {
      if (!hasPermission(auth.permissions, permission)) {
        throw new DomainError(`Publishing this page requires ${permission}`, "FORBIDDEN", 403, {
          permission,
        });
      }
    }

    const result = await deps.pagePublisher.publishPage({
      orgId,
      task,
      drafts: page.items,
      audit: auditFor(auth),
    });
    if (deps.audit) {
      try {
        await deps.audit({
          orgId,
          action: "agent.page.published",
          actorType: "human",
          subjectType: "agent_task",
          subjectId: task.id,
          actorId: auth.userId,
          metadata: {
            runId: task.id,
            path: result.path,
            locale: result.locale,
            routeId: result.routeId,
            layoutId: result.layoutId,
            contentRef: result.contentRef,
          },
        });
      } catch (cause) {
        noteSwallowed("agent.page-publish.audit", cause);
      }
    }
    return ok(c, parseWire(agentRouteTable.publishPage.response, result, "agent page publish"));
  });
}
