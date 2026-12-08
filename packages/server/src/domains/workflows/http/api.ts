import {
  type WorkflowRouteOperation,
  workflowCreateDefinitionBodySchema,
  workflowDeliverEventBodySchema,
  workflowRouteTable,
  workflowRunEventsQuerySchema,
  workflowRunListQuerySchema,
  workflowStartRunBodySchema,
  workflowTokenMintBodySchema,
  workflowValidateBodySchema,
} from "@noname/contracts/workflows";
import type { Context } from "hono";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { parseWire } from "../../../kernel/http/parsed-response";
import { error, errorCodeForStatus, notFound, ok } from "../../../kernel/http/respond";
import { requireAuthenticatedUser } from "../../auth/http/middleware";
import { workflowCapabilities } from "../capabilities";
import { validateWorkflowDocument } from "../document";
import { enqueueWorkflowAdvance, type WorkflowAdvanceJob } from "../event-queue";
import type { WorkflowRunView, WorkflowService } from "../service";
import { WORKFLOW_TOKEN_MAX_TTL_MS, WORKFLOW_TOKEN_MIN_TTL_MS } from "../token";
import type { WorkflowTokenService } from "../token-service";
import { denyTokenCaller, resolveWorkflowCaller, type WorkflowCaller } from "./caller";
import {
  projectDefinition,
  projectDefinitions,
  projectEvent,
  projectRunList,
  projectRunView,
} from "./projection";

/**
 * `/api/workflows` — the workflow API, for the admin **and** for external callers (A3).
 *
 * Four rules, each enforced here rather than documented and hoped for:
 *
 * 1. **Every response is contract-parsed** (`parseWire` against the route table's descriptor). The route table is
 *    also what the SDK is generated from, so a shape the server invents is a shape nothing else knows about — and
 *    the parse runs on the **serialized** payload, so a `Date` that becomes a string is validated as one.
 * 2. **Every response is a projection** (`http/projection.ts`): the run row's lease columns and the actor's
 *    permission list never reach the wire, the list route serves the summary shape, and the runner's reserved
 *    facts are stripped before the contract — which itself refuses one that survived.
 * 3. **Two credential kinds, one route table** (`http/caller.ts`): a session (JWT) or a scoped workflow token. A
 *    token reaches only the routes its scopes describe and only its own tenant and workflow; the authoring
 *    surface (definitions, the manifest, the publish gate) and the token management surface are session-only.
 * 4. **Refusals are coded** — the token vocabular `WORKFLOW_TOKEN_ERROR_CODES` for credentials, status-derived
 *    codes for everything else — so a caller branches on a discriminator, not on a message (CON-04).
 *
 * Authorization for a *run* is authorization to send: a `send` step calls the comms gate, so starting a run is a
 * write, not a read.
 */
export function createWorkflowsRoutes(
  service?: WorkflowService,
  options: { tokens?: WorkflowTokenService } = {},
) {
  const routes = new Hono();
  const tokens = options.tokens;

  /** The route table's response schemas are a union; the helpers parse whatever descriptor the operation names. */
  type ZodTypeAny = z.ZodTypeAny;

  const unavailable = (c: Context) =>
    error(
      c,
      "The workflow runner is not configured on this deployment",
      503,
      "SERVICE_UNAVAILABLE",
    );

  const tokenStoreUnavailable = (c: Context) =>
    error(
      c,
      "The workflow token store is not configured on this deployment",
      503,
      "WORKFLOW_TOKEN_STORE_UNAVAILABLE",
    );

  /**
   * A service refusal: its status and message, with the contract's code and — for a validation refusal — the
   * issue list the builder puts beside the step it belongs to.
   */
  function respondFailure(
    c: Context,
    failure: { status: number; error: string; issues?: unknown[] },
  ): Response {
    const status = failure.status as ContentfulStatusCode;
    const code = errorCodeForStatus(status);
    // `issues` is domain detail on top of the envelope: `error` and `code` are present either way, and a client
    // that parsed the envelope still sees them (the schema is non-strict).
    if (failure.issues && failure.issues.length > 0) {
      return c.json({ error: failure.error, code, issues: failure.issues }, status);
    }
    return error(c, failure.error, status, code);
  }

  /** The success path: project, then parse against the route's own descriptor. */
  function answer(c: Context, operation: WorkflowRouteOperation, payload: unknown) {
    const route = workflowRouteTable[operation] as { response: ZodTypeAny };
    return ok(c, parseWire(route.response, payload, `workflows.${operation}`));
  }

  function answerAccepted(c: Context, operation: WorkflowRouteOperation, payload: unknown) {
    const route = workflowRouteTable[operation] as { response: ZodTypeAny };
    return ok(c, parseWire(route.response, payload, `workflows.${operation}`), 202);
  }

  /**
   * A session-only route: a workflow credential is refused with the same coded envelope as any other.
   *
   * The return type is the **human** arm on purpose — the routes below then use `userId` without re-narrowing, and a
   * token caller cannot reach them at all.
   */
  async function sessionCaller(
    c: Context,
    mode: "reader" | "writer",
  ): Promise<Extract<WorkflowCaller, { kind: "human" }> | Response> {
    const caller = await resolveWorkflowCaller(c, { session: mode, scope: null, tokens });
    if (caller instanceof Response) return caller;
    const denied = denyTokenCaller(c, caller);
    if (denied) return denied;
    return caller as Extract<WorkflowCaller, { kind: "human" }>;
  }

  /**
   * The run a token caller names, and the refusal when it is not its own workflow.
   *
   * The read is only needed for a token (the service already applies the tenant boundary for a session), and the
   * workflow name is what a token is scoped to — the run row is the only place a run id resolves to one.
   */
  async function runViewFor(
    c: Context,
    workflowService: WorkflowService,
    caller: WorkflowCaller,
    runId: string,
  ): Promise<WorkflowRunView | Response> {
    const view = await workflowService.getRun(caller.orgId, runId);
    if (!view) return notFound(c, "Workflow run not found");
    if (caller.kind === "token" && view.run.name !== caller.workflow) {
      return error(
        c,
        "Workflow token is for a different workflow",
        403,
        "WORKFLOW_WORKFLOW_MISMATCH",
      );
    }
    return view;
  }

  /** The ownership check alone, for resume/cancel (which answer with the service's own row). */
  async function guardRunWorkflow(
    c: Context,
    workflowService: WorkflowService,
    caller: WorkflowCaller,
    runId: string,
  ): Promise<Response | null> {
    if (caller.kind !== "token") return null;
    const verdict = await runViewFor(c, workflowService, caller, runId);
    return verdict instanceof Response ? verdict : null;
  }

  /* -----------------------------------------------------------------------------------------------
   * Authoring (session only — a runtime credential does not author)
   * --------------------------------------------------------------------------------------------- */

  routes.get("/capabilities", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;
    return answer(c, "capabilities", workflowCapabilities());
  });

  routes.post("/validate", async (c) => {
    const auth = await requireAuthenticatedUser(c);
    if (auth instanceof Response) return auth;

    const parsed = workflowValidateBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid validation request", 400, "BAD_REQUEST");

    const result = validateWorkflowDocument(parsed.data.document, {
      driver: parsed.data.driver,
    });
    // 200 for an invalid document: validity is the payload, not the status, so a caller may render the issues.
    return answer(c, "validate", {
      valid: result.valid,
      issues: result.issues,
      document: result.valid ? result.document : null,
    });
  });

  routes.post("/definitions", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    // The body is parsed with the route table's own descriptor — the same one the SDK types its call from.
    const parsed = workflowCreateDefinitionBodySchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsed.success) return error(c, "Invalid definition request", 400, "BAD_REQUEST");
    const result = await service.createDraft(caller.orgId, caller.userId, parsed.data.document);
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "createDefinition", projectDefinition(result.value));
  });

  routes.get("/definitions", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "reader");
    if (caller instanceof Response) return caller;
    return answer(
      c,
      "definitions",
      projectDefinitions(await service.listDefinitions(caller.orgId)),
    );
  });

  routes.post("/definitions/:id/publish", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    const result = await service.publish(caller.orgId, caller.userId, c.req.param("id"));
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "publishDefinition", projectDefinition(result.value));
  });

  /* -----------------------------------------------------------------------------------------------
   * Runs
   * --------------------------------------------------------------------------------------------- */

  routes.post("/runs", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "writer", scope: "start", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowStartRunBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid run request", 400, "BAD_REQUEST");
    if (caller.kind === "token" && caller.workflow !== parsed.data.name) {
      return error(
        c,
        "Workflow token is for a different workflow",
        403,
        "WORKFLOW_WORKFLOW_MISMATCH",
      );
    }
    const result = await service.startRun(
      caller.orgId,
      // A token-started run has no human behind it: the token id is the actor, and it lands on the run's events.
      caller.kind === "human" ? caller.userId : `workflow-token:${caller.tokenId}`,
      parsed.data,
      // A token holds no tenant permissions, so a run it starts can never export — the export seam fails closed on
      // an empty list. That is the intended consequence of a scoped credential: start and deliver, not exfiltrate.
      caller.kind === "human" ? caller.permissions : [],
    );
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "startRun", projectRunView(result.value));
  });

  routes.get("/runs", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "reader", scope: "read", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowRunListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return error(c, "Invalid run query", 400, "BAD_REQUEST");
    if (caller.kind === "token") {
      if (parsed.data.name && parsed.data.name !== caller.workflow) {
        return error(
          c,
          "Workflow token is for a different workflow",
          403,
          "WORKFLOW_WORKFLOW_MISMATCH",
        );
      }
      // Applied, not trusted to the caller: a token's list is its own workflow's, always.
      parsed.data.name = caller.workflow;
    }
    return answer(c, "runs", projectRunList(await service.listRuns(caller.orgId, parsed.data)));
  });

  routes.get("/runs/:id", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "reader", scope: "read", tokens });
    if (caller instanceof Response) return caller;
    const view = await runViewFor(c, service, caller, c.req.param("id"));
    if (view instanceof Response) return view;
    return answer(c, "run", projectRunView(view));
  });

  /**
   * The timeline alone (A3): a machine caller polls this between deliveries.
   *
   * `afterSeq` is exclusive, so a poll returns what happened since the last one and the client keeps its own
   * cursor. An `afterSeq` beyond the last event is an empty page, not an error.
   */
  routes.get("/runs/:id/events", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "reader", scope: "read", tokens });
    if (caller instanceof Response) return caller;
    const view = await runViewFor(c, service, caller, c.req.param("id"));
    if (view instanceof Response) return view;
    const parsed = workflowRunEventsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return error(c, "Invalid timeline query", 400, "BAD_REQUEST");
    const afterSeq = parsed.data.afterSeq;
    const events =
      afterSeq === undefined ? view.events : view.events.filter((event) => event.seq > afterSeq);
    return answer(c, "runEvents", { runId: view.run.id, events: events.map(projectEvent) });
  });

  routes.post("/runs/:id/resume", async (c) => {
    if (!service) return unavailable(c);
    // Resume advances a parked run: the `deliver` verb, because it is the same effect as an event arriving.
    const caller = await resolveWorkflowCaller(c, { session: "writer", scope: "deliver", tokens });
    if (caller instanceof Response) return caller;
    const runId = c.req.param("id");
    const denied = await guardRunWorkflow(c, service, caller, runId);
    if (denied) return denied;
    const result = await service.resumeRun(caller.orgId, runId);
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "resumeRun", projectRunView(result.value));
  });

  routes.post("/runs/:id/cancel", async (c) => {
    if (!service) return unavailable(c);
    // Whoever may start a run may stop one: a scoped token without cancel could never undo its own mistake, and a
    // separate scope would make "start but never cancel" a supported configuration.
    const caller = await resolveWorkflowCaller(c, { session: "writer", scope: "start", tokens });
    if (caller instanceof Response) return caller;
    const runId = c.req.param("id");
    const denied = await guardRunWorkflow(c, service, caller, runId);
    if (denied) return denied;
    const result = await service.cancelRun(
      caller.orgId,
      caller.kind === "human" ? caller.userId : `workflow-token:${caller.tokenId}`,
      runId,
    );
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "cancelRun", projectRunView(result.value));
  });

  /**
   * Event intake: resolve every waiting run parked on this event.
   *
   * Accepted, not delivered: the worker resolves waiting runs and retries (SRV-EX-12). A **token** delivery names
   * its workflow in the job, and the service filters the wait list by it — without that filter a token scoped to
   * one workflow could advance another workflow's waits on the same event name, which is a cross-workflow action
   * under a perfectly valid signature.
   */
  routes.post("/events", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "writer", scope: "deliver", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowDeliverEventBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid workflow event", 400, "BAD_REQUEST");
    const job: WorkflowAdvanceJob = {
      orgId: caller.orgId,
      event: parsed.data.event,
      payload: parsed.data.payload ?? null,
      correlationKey: parsed.data.correlationKey ?? null,
      // A session delivers tenant-wide (unchanged); a token delivers into its own workflow only.
      workflow: caller.kind === "token" ? caller.workflow : null,
    };
    await enqueueWorkflowAdvance(job);
    return answerAccepted(c, "deliverEvent", { accepted: true });
  });

  /**
   * Backlog: what an operator alarms on. `waiting` is the queue depth, `due` is what the next sweep would take, and
   * `oldestWaitingAt` is how stale the oldest parked run is — a growing age with a flat `due` means the sweep is
   * not running (dry-run), not that work is arriving. Tenant-wide, so session-only.
   */
  routes.get("/backlog", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "reader");
    if (caller instanceof Response) return caller;
    return answer(c, "backlog", await service.backlog());
  });

  /* -----------------------------------------------------------------------------------------------
   * Scoped tokens (session only: a credential that can mint credentials is not scoped)
   * --------------------------------------------------------------------------------------------- */

  routes.post("/tokens", async (c) => {
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    if (!tokens) return tokenStoreUnavailable(c);
    const parsed = workflowTokenMintBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid token request", 400, "BAD_REQUEST");
    const ttlMs =
      parsed.data.ttlMinutes === undefined
        ? undefined
        : Math.min(
            Math.max(parsed.data.ttlMinutes * 60_000, WORKFLOW_TOKEN_MIN_TTL_MS),
            WORKFLOW_TOKEN_MAX_TTL_MS,
          );
    const minted = await tokens.mint({
      orgId: caller.orgId,
      workflow: parsed.data.workflow,
      createdBy: caller.userId,
      ...(parsed.data.scopes ? { scopes: parsed.data.scopes } : {}),
      ...(ttlMs !== undefined ? { ttlMs } : {}),
    });
    return answer(c, "mintToken", {
      id: minted.record.id,
      orgId: minted.record.orgId,
      workflow: minted.record.workflow,
      scopes: minted.record.scopes,
      token: minted.token,
      createdAt: minted.record.createdAt,
      expiresAt: minted.record.expiresAt,
    });
  });

  routes.get("/tokens", async (c) => {
    const caller = await sessionCaller(c, "reader");
    if (caller instanceof Response) return caller;
    if (!tokens) return tokenStoreUnavailable(c);
    return answer(c, "tokens", { tokens: await tokens.list(caller.orgId) });
  });

  routes.delete("/tokens/:id", async (c) => {
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    if (!tokens) return tokenStoreUnavailable(c);
    const id = c.req.param("id");
    const revoked = await tokens.revoke(caller.orgId, id);
    if (!revoked) return notFound(c, "Workflow token not found");
    return answer(c, "revokeToken", { ...revoked, id });
  });

  return routes;
}
