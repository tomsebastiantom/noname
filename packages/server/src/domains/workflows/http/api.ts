import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { WORKFLOW_RUN_STATUSES } from "@noname/contracts/workflows";
import type { Context } from "hono";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { requireActorPermission, requireAuthenticatedUser } from "../../auth/http/middleware";
import { workflowCapabilities } from "../capabilities";
import { EVENT_NAME_PATTERN, validateWorkflowDocument, WORKFLOW_DRIVERS } from "../document";
import { enqueueWorkflowAdvance, type WorkflowAdvanceJob } from "../event-queue";
import type { WorkflowOperation, WorkflowService } from "../service";

/**
 * `/api/workflows`.
 *
 * - P0 (always): `GET /capabilities` — the contract the builder and the agent both read; `POST /validate`
 *   — the publish gate as a query.
 * - P1 (when the service is wired): definitions and runs. Writes require `machines:define` (the
 *   definition permission RFC-001 §7.3 names, until RFC-005 introduces a workflow-specific one); reads
 *   require `machines:read`.
 *
 * Authorization for a *run* is authorization to send: a `send` step calls the comms gate, so starting a
 * run is a write, not a read.
 */
export function createWorkflowsRoutes(service?: WorkflowService) {
  const routes = new Hono();

  const requireReader = async (c: Context) => {
    // The actor guard, so a caller holding the read permission in either vocabulary can read a run. No behaviour is
    // relaxed: `machines:read` is a kernel key, and the guard checks the kernel set for it.
    const auth = await requireActorPermission(c, PERMISSIONS.MACHINES_READ);
    return auth instanceof Response ? auth : null;
  };
  /**
   * Writes need the definition permission and an org; the actor id goes into the definition row.
   *
   * The **actor guard** (not the deprecated kernel-only helper) is what makes C2 work: it resolves the caller's kernel and
   * vertical permissions, and both are carried onto the run so a later `export` step can be authorised without a request
   * — including a dataset keyed by a vertical permission (`commerce.orders` → `commerce:orders_view`). Only a human may
   * start or publish, which the deprecated helper enforced implicitly; it is an explicit check here.
   */
  const authorizeWriter = async (
    c: Context,
  ): Promise<
    { orgId: string; userId: string; permissions: readonly PermissionName[] } | Response
  > => {
    const auth = await requireActorPermission(c, PERMISSIONS.MACHINES_DEFINE);
    if (auth instanceof Response) return auth;
    if (auth.type !== "human") return c.json({ error: "Forbidden" }, 403);
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    return {
      orgId,
      userId: auth.userId,
      permissions: [...auth.permissions, ...(auth.verticalPermissions ?? [])],
    };
  };
  const unavailable = (c: Context) =>
    c.json({ error: "The workflow runner is not configured on this deployment" }, 503);

  function respond<T>(c: Context, result: WorkflowOperation<T>) {
    if (result.ok) return ok(c, result.value);
    return c.json(
      { error: result.error, ...(result.issues ? { issues: result.issues } : {}) },
      result.status as ContentfulStatusCode,
    );
  }

  routes.get("/capabilities", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    return ok(c, workflowCapabilities());
  });

  routes.post("/validate", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const body = await c.req.json().catch(() => null);
    const parsed = z
      .strictObject({
        document: z.unknown(),
        driver: z.enum(WORKFLOW_DRIVERS).optional(),
      })
      .safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "Invalid validation request", details: parsed.error.flatten() }, 400);
    }

    const result = validateWorkflowDocument(parsed.data.document, {
      driver: parsed.data.driver,
    });
    return ok(c, {
      valid: result.valid,
      issues: result.issues,
      document: result.valid ? result.document : null,
    });
  });

  routes.post("/definitions", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    const body = await c.req.json().catch(() => null);
    const document = (body as { document?: unknown } | null)?.document;
    return respond(c, await service.createDraft(actor.orgId, actor.userId, document));
  });

  routes.get("/definitions", async (c) => {
    if (!service) return unavailable(c);
    const denied = await requireReader(c);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    return ok(c, { definitions: await service.listDefinitions(orgId) });
  });

  routes.post("/definitions/:id/publish", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    return respond(c, await service.publish(actor.orgId, actor.userId, c.req.param("id")));
  });

  routes.post("/runs", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    const parsed = z
      .strictObject({
        name: z.string().min(1).max(64),
        input: z.record(z.string(), z.unknown()).optional(),
        driver: z.enum(WORKFLOW_DRIVERS).optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid run request", details: parsed.error.flatten() }, 400);
    }
    return respond(
      c,
      await service.startRun(actor.orgId, actor.userId, parsed.data, actor.permissions),
    );
  });

  routes.get("/runs", async (c) => {
    if (!service) return unavailable(c);
    const denied = await requireReader(c);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    const parsed = z
      .strictObject({
        name: z.string().min(1).max(64).optional(),
        status: z.enum(WORKFLOW_RUN_STATUSES).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      })
      .safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "Invalid run query", details: parsed.error.flatten() }, 400);
    }
    return ok(c, await service.listRuns(orgId, parsed.data));
  });

  routes.get("/runs/:id", async (c) => {
    if (!service) return unavailable(c);
    const denied = await requireReader(c);
    if (denied) return denied;
    const orgId = getOrgId(c);
    if (!orgId) return c.json({ error: "org id required" }, 400);
    const view = await service.getRun(orgId, c.req.param("id"));
    return view ? ok(c, view) : notFound(c, "Workflow run not found");
  });

  /**
   * Backlog: what an operator alarms on. `waiting` is the queue depth, `due` is what the next sweep
   * would take, and `oldestWaitingAt` is how stale the oldest parked run is — a growing age with a
   * flat `due` means the sweep is not running (dry-run), not that work is arriving.
   */
  routes.get("/backlog", async (c) => {
    if (!service) return unavailable(c);
    const denied = await requireReader(c);
    if (denied) return denied;
    return ok(c, await service.backlog());
  });

  routes.post("/runs/:id/resume", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    return respond(c, await service.resumeRun(actor.orgId, c.req.param("id")));
  });

  routes.post("/runs/:id/cancel", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    return respond(c, await service.cancelRun(actor.orgId, actor.userId, c.req.param("id")));
  });

  /**
   * Event intake: resolve every waiting run parked on this event.
   *
   * It is a writer route because delivering an event can send (the `await` continuation may be a
   * `send`). Provider webhooks and comms callbacks will call the same service method when they are
   * wired (P3); this route is the server-to-server seam until then.
   */
  routes.post("/events", async (c) => {
    if (!service) return unavailable(c);
    const actor = await authorizeWriter(c);
    if (actor instanceof Response) return actor;
    const parsed = z
      .strictObject({
        event: z.string().regex(EVENT_NAME_PATTERN),
        /** Which wait this event answers (e.g. the customer id); omitted = only unkeyed waits match. */
        correlationKey: z.string().min(1).max(256).optional(),
        payload: z.unknown().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid workflow event", details: parsed.error.flatten() }, 400);
    }
    // Accepted, not delivered: the worker resolves waiting runs and retries (SRV-EX-12). Callers stop receiving a count synchronously — that is the accepted
    // consequence recorded with the decision.
    const job: WorkflowAdvanceJob = {
      orgId: actor.orgId,
      event: parsed.data.event,
      payload: parsed.data.payload ?? null,
      correlationKey: parsed.data.correlationKey ?? null,
    };
    await enqueueWorkflowAdvance(job);
    return c.json({ data: { accepted: true }, meta: { status: 202 } }, 202);
  });

  return routes;
}
