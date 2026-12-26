import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from "@noname/contracts";
import {
  type WorkflowRouteOperation,
  workflowCreateWorkflowBodySchema,
  workflowDeliverEventBodySchema,
  workflowListQuerySchema,
  workflowRouteTable,
  workflowRunEventsQuerySchema,
  workflowRunListQuerySchema,
  workflowSaveDraftBodySchema,
  workflowStartRunBodySchema,
  workflowTokenListQuerySchema,
  workflowTokenMintBodySchema,
  workflowValidateBodySchema,
} from "@noname/contracts/workflows";
import type { Context } from "hono";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";
import { DomainError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { currentRequestId } from "../../../kernel/http/request-context";
import { error, errorCodeForStatus, notFound, ok } from "../../../kernel/http/respond";
import { logLine } from "../../../platform/logger";
import { getOrgId } from "../../../platform/org";
import { bearerToken, requireAuthenticatedUser } from "../../auth/http/middleware";
import { workflowCapabilities } from "../capabilities";
import type { WorkflowDocumentAudit } from "../definition-audit";
import { recordWorkflowDocumentAudit } from "../definition-audit";
import { validateWorkflowDocument } from "../document";
import { enqueueWorkflowAdvance, type WorkflowAdvanceJob } from "../event-queue";
import { WORKFLOW_DEFINE_CAPABILITY } from "../lifecycle";
import {
  assertWorkflowListCursorPosition,
  assertWorkflowRunCursorPosition,
  WORKFLOW_LIST_CURSOR_KIND,
  WORKFLOW_RUN_LIST_CURSOR_KIND,
  type WorkflowRunView,
  type WorkflowService,
  workflowListFingerprint,
  workflowRunCursorCodec,
  workflowRunListFingerprint,
} from "../service";
import { isWorkflowToken, WORKFLOW_TOKEN_MAX_TTL_MS, WORKFLOW_TOKEN_MIN_TTL_MS } from "../token";
import { recordWorkflowTokenAudit, type WorkflowTokenAudit } from "../token-audit";
import {
  assertWorkflowTokenCursorPosition,
  WORKFLOW_TOKEN_LIST_CURSOR_KIND,
  WORKFLOW_TOKEN_STORE_UNAVAILABLE,
  type WorkflowTokenService,
  workflowTokenListFingerprint,
} from "../token-service";
import {
  denyTokenCaller,
  resolveWorkflowCaller,
  type WorkflowCaller,
  type WorkflowSessionMode,
} from "./caller";
import {
  projectBacklog,
  projectEvent,
  projectRetireResult,
  projectRunList,
  projectRunView,
  projectWorkflow,
  projectWorkflowList,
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
 *    surface (definitions, the manifest, the publish gate) and the token management surface are session-only. A
 *    session authoring a draft needs `workflows:draft` (a human or an agent); publishing/retiring/starting need the
 *    human `runtime:define` (RFC-WORKFLOW-005 §D7, D-019).
 * 4. **Refusals are coded** — the token vocabulary `WORKFLOW_TOKEN_ERROR_CODES` for credentials, status-derived
 *    codes for everything else — so a caller branches on a discriminator, not on a message (CON-04).
 *
 * Authorization for a *run* is authorization to send: a `send` step calls the comms gate, so starting a run is a
 * write, not a read.
 */
export function createWorkflowsRoutes(
  service?: WorkflowService,
  options: {
    tokens?: WorkflowTokenService;
    /**
     * Where a token mint/revoke is recorded (the evidence chain). Injected by composition; absent, nothing is recorded
     * at this layer and a production deployment logs a warning (see `token-audit.ts`).
     */
    audit?: WorkflowTokenAudit;
    /**
     * Where a definition **publish/retire** is recorded (RFC-WORKFLOW-005 §D6). A second seam rather than a wider token
     * event because the two subjects differ (a credential vs a version); absent, a production deployment warns.
     */
    lifecycleAudit?: WorkflowDocumentAudit;
    /**
     * The shared opaque-cursor codec. Composition may inject it; absent, the same lazy env-configured
     * codec the service uses is resolved on the first run-list call (no hardcoded key).
     */
    cursorCodec?: CursorCodec;
  } = {},
) {
  const routes = new Hono();
  const tokens = options.tokens;
  const audit = options.audit;
  const lifecycleAudit = options.lifecycleAudit;
  const resolveCursorCodec = () => options.cursorCodec ?? workflowRunCursorCodec();

  /** The shared cursor/limit errors keep their named code and details on the wire. */
  const pageError = (c: Context, cause: unknown) => {
    if (cause instanceof DomainError) {
      return c.json(
        { error: cause.message, code: cause.code, details: cause.details },
        cause.httpStatus,
      );
    }
    throw cause;
  };

  // A production deployment that forgot a sink should be visible at boot, not silently unaudited (the capability
  // route's rule, applied to the credential surface and to the lifecycle).
  if (process.env.NODE_ENV === "production") {
    if (!audit && tokens) {
      logLine("warn", "workflows.token.audit.missing", {
        detail:
          "no workflow token audit sink is wired; mint and revoke are not recorded in the evidence chain",
      });
    }
    if (!lifecycleAudit) {
      logLine("warn", "workflows.definition.audit.missing", {
        detail:
          "no workflow definition audit sink is wired; draft authoring, publish and retire are not recorded in the evidence chain",
      });
    }
  }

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
    error(c, WORKFLOW_TOKEN_STORE_UNAVAILABLE.message, 503, WORKFLOW_TOKEN_STORE_UNAVAILABLE.code);

  /**
   * Run a token-store operation, mapping a dependency failure to the coded 503.
   *
   * The service already turns a store exception into a `ServiceUnavailableError`; mapping it here as well means the
   * route answers the contract's code (`WORKFLOW_TOKEN_STORE_UNAVAILABLE`) instead of the generic
   * `SERVICE_UNAVAILABLE`, and the failure is logged rather than swallowed.
   */
  async function withTokenStore<T>(
    c: Context,
    operation: string,
    run: () => Promise<T>,
  ): Promise<T | Response> {
    try {
      return await run();
    } catch (cause) {
      logLine("error", "workflows.token.store_failed", {
        operation,
        detail: cause instanceof Error ? cause.message : String(cause),
      });
      return tokenStoreUnavailable(c);
    }
  }

  /**
   * The authoring routes the manifest and the publish gate live on: any signed-in caller may use them, and a
   * **workflow token gets the route's coded refusal** rather than a bare 401 from the session guard.
   *
   * They are not routed through `resolveWorkflowCaller` because they need no tenant permission (the manifest is the
   * published contract; validation is the same judge the builder uses), but they must still say the right thing to a
   * aggregate credential — "this surface is not token-authorizable", coded `FORBIDDEN`, as the docs promise.
   */
  async function sessionOnlyAnyUser(c: Context): Promise<Response | null> {
    if (isWorkflowToken(bearerToken(c))) {
      return error(c, "A workflow token cannot use this route", 403, "FORBIDDEN");
    }
    const auth = await requireAuthenticatedUser(c);
    return auth instanceof Response ? auth : null;
  }

  /**
   * A service refusal: its status and message, with the contract's code and — for a validation refusal — the
   * issue list the builder puts beside the step it belongs to.
   *
   * A refusal that carries its own `code` keeps it: the lifecycle's refusals (`WORKFLOW_RETIRED`,
   * `WORKFLOW_ALREADY_PUBLISHED`) are discriminators a caller branches on, and deriving `CONFLICT` from the status
   * would erase exactly the distinction they exist for (CON-04).
   */
  function respondFailure(
    c: Context,
    failure: { status: number; error: string; code?: string; issues?: unknown[] },
  ): Response {
    const status = failure.status as ContentfulStatusCode;
    const code = failure.code ?? errorCodeForStatus(status);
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
   * The return type is the **session** arm on purpose — the routes below then use `caller.actor` without re-narrowing, and
   * a token caller cannot reach them at all.
   */
  async function sessionCaller(
    c: Context,
    mode: WorkflowSessionMode,
  ): Promise<Extract<WorkflowCaller, { kind: "session" }> | Response> {
    const caller = await resolveWorkflowCaller(c, { session: mode, scope: null, tokens });
    if (caller instanceof Response) return caller;
    const denied = denyTokenCaller(c, caller);
    if (denied) return denied;
    return caller as Extract<WorkflowCaller, { kind: "session" }>;
  }

  /**
   * Record an agent- or human-authored working draft. Publish/retire are the accountable review gate; the draft rows
   * make "an agent proposed this version on behalf of that person" visible in the evidence chain (D-019).
   */
  async function recordDraftAudit(
    caller: Extract<WorkflowCaller, { kind: "session" }>,
    view: {
      id: string;
      name: string;
      versions: readonly { id: string; version: number; status: string }[];
    },
    action: "workflow.definition.drafted" | "workflow.definition.draft_saved",
  ) {
    const draft = view.versions.find((version) => version.status === "draft");
    if (!draft) return;
    const requestId = currentRequestId();
    await recordWorkflowDocumentAudit(lifecycleAudit, {
      orgId: caller.orgId,
      action,
      actorId: caller.actor.id,
      actorKind: caller.actor.kind,
      ...(caller.actor.onBehalfOf ? { onBehalfOf: caller.actor.onBehalfOf } : {}),
      workflowId: view.id,
      definitionId: draft.id,
      workflow: view.name,
      version: draft.version,
      ...(requestId ? { requestId } : {}),
    });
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
    page: { afterSeq?: number; limit?: number } = {},
  ): Promise<WorkflowRunView | Response> {
    const view = await workflowService.getRun(caller.orgId, runId, page);
    if (!view) return notFound(c, "Workflow run not found");
    if (caller.kind === "token" && view.run.workflowId !== caller.workflowId) {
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
   * Authoring (session only — a workflow token does not author; the session mode decides which session capability)
   * --------------------------------------------------------------------------------------------- */

  routes.get("/capabilities", async (c) => {
    const denied = await sessionOnlyAnyUser(c);
    if (denied) return denied;
    return answer(c, "capabilities", workflowCapabilities());
  });

  routes.post("/validate", async (c) => {
    const denied = await sessionOnlyAnyUser(c);
    if (denied) return denied;

    const parsed = workflowValidateBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid validation request", 400, "BAD_REQUEST");

    // The same reference check the service applies on save/publish: a `workflow` step must name a workflow that exists
    // in this workspace. Without a mounted service the pure validator answers shape only (as before).
    const orgId = getOrgId(c);
    const knownWorkflowIds =
      service && orgId
        ? new Set((await service.listWorkflows(orgId)).map((workflow) => workflow.id))
        : undefined;
    const result = validateWorkflowDocument(parsed.data.document, {
      driver: parsed.data.driver,
      ...(parsed.data.workflowId ? { selfWorkflowId: parsed.data.workflowId } : {}),
      ...(knownWorkflowIds ? { knownWorkflowIds } : {}),
    });
    // 200 for an invalid document: validity is the payload, not the status, so a caller may render the issues.
    return answer(c, "validate", {
      valid: result.valid,
      issues: result.issues,
      document: result.valid ? result.document : null,
    });
  });

  /**
   * The operator's workflow list: one row per workflow (id, display name, versions). Versions are nested, never list rows.
   */
  routes.get("/", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "definition-reader");
    if (caller instanceof Response) return caller;
    const parsed = workflowListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        try {
          parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
        } catch (cause) {
          return pageError(c, cause);
        }
      }
      return error(c, "Invalid workflow query", 400, "BAD_REQUEST");
    }
    try {
      let limit = parsed.data.limit;
      let position: ReturnType<typeof assertWorkflowListCursorPosition> | null = null;
      if (parsed.data.cursor !== undefined) {
        const request = parsePageRequest<CursorPosition>(c, {
          codec: resolveCursorCodec(),
          kind: WORKFLOW_LIST_CURSOR_KIND,
          fingerprint: workflowListFingerprint(),
          defaultLimit: DEFAULT_PAGE_LIMIT,
          maxLimit: MAX_PAGE_LIMIT,
        });
        limit = request.limit;
        position =
          request.position === null ? null : assertWorkflowListCursorPosition(request.position);
      }
      const page = await service.listWorkflowPage(caller.orgId, {
        limit,
        position,
      });
      return answer(c, "workflows", projectWorkflowList(page));
    } catch (cause) {
      return pageError(c, cause);
    }
  });

  routes.post("/", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "drafter");
    if (caller instanceof Response) return caller;
    const parsed = workflowCreateWorkflowBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid workflow request", 400, "BAD_REQUEST");
    // `seedKey` is the seeder's idempotency marker, not a drafter capability: keep it on the accountable runtime path.
    // An agent actor is never `human`, and agents cannot hold runtime:define in production; both checks are explicit.
    if (
      parsed.data.seedKey &&
      (caller.actor.kind !== "human" || !caller.permissions.includes(WORKFLOW_DEFINE_CAPABILITY))
    ) {
      return error(c, "A workflow seedKey requires runtime:define", 403, "FORBIDDEN");
    }
    const result = parsed.data.seedKey
      ? await service.createWorkflow(caller.orgId, caller.actor, parsed.data.document, {
          seedKey: parsed.data.seedKey,
        })
      : await service.createWorkflow(caller.orgId, caller.actor, parsed.data.document);
    if (!result.ok) return respondFailure(c, result);
    await recordDraftAudit(caller, result.value, "workflow.definition.drafted");
    return answer(c, "createWorkflow", projectWorkflow(result.value));
  });

  /** S1: update the one working draft in place. No version is allocated and the live version is untouched. */
  routes.put("/:workflowId/draft", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "drafter");
    if (caller instanceof Response) return caller;
    const parsed = workflowSaveDraftBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid draft request", 400, "BAD_REQUEST");
    const result = await service.saveDraft(
      caller.orgId,
      caller.actor,
      c.req.param("workflowId"),
      parsed.data.document,
    );
    if (!result.ok) return respondFailure(c, result);
    await recordDraftAudit(caller, result.value, "workflow.definition.draft_saved");
    return answer(c, "saveWorkflowDraft", projectWorkflow(result.value));
  });

  routes.post("/:workflowId/publish", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    const result = await service.publishWorkflow(
      caller.orgId,
      caller.actor,
      c.req.param("workflowId"),
    );
    if (!result.ok) return respondFailure(c, result);
    const draft = result.value.versions.find((version) => version.publishedAt !== null);
    // The newest published version is the one this publish made live; history shows its id/version/name.
    const newestPublished = [...result.value.versions]
      .filter((version) => version.status === "published")
      .sort((a, b) => b.version - a.version)[0];
    const requestId = currentRequestId();
    if (newestPublished) {
      await recordWorkflowDocumentAudit(lifecycleAudit, {
        orgId: caller.orgId,
        action: "workflow.definition.published",
        actorId: caller.actor.id,
        actorKind: caller.actor.kind,
        workflowId: result.value.id,
        definitionId: newestPublished.id,
        workflow: result.value.name,
        version: newestPublished.version,
        ...(requestId ? { requestId } : {}),
      });
    }
    void draft;
    return answer(c, "publishWorkflow", projectWorkflow(result.value));
  });

  routes.post("/:workflowId/versions/:versionId/retire", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    const version = await service.getDocument(caller.orgId, c.req.param("versionId"));
    // The workflow in the path must own the version: a version id alone must not let a wrong URL retire it.
    if (!version || version.workflowId !== c.req.param("workflowId")) {
      return notFound(c, "Workflow version not found");
    }
    const result = await service.retire(caller.orgId, caller.actor, version.id);
    if (!result.ok) return respondFailure(c, result);
    const requestId = currentRequestId();
    await recordWorkflowDocumentAudit(lifecycleAudit, {
      orgId: caller.orgId,
      action: "workflow.definition.retired",
      actorId: caller.actor.id,
      actorKind: caller.actor.kind,
      workflowId: result.value.definition.workflowId,
      definitionId: result.value.definition.id,
      workflow: result.value.definition.name,
      version: result.value.definition.version,
      stateMachineInstances: result.value.stateMachineInstances,
      ...(requestId ? { requestId } : {}),
    });
    return answer(c, "retireDefinition", projectRetireResult(result.value));
  });

  routes.post("/runs", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "writer", scope: "start", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowStartRunBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid run request", 400, "BAD_REQUEST");
    if (caller.kind === "token" && caller.workflowId !== parsed.data.workflowId) {
      return error(
        c,
        "Workflow token is for a different workflow",
        403,
        "WORKFLOW_WORKFLOW_MISMATCH",
      );
    }
    const result = await service.startRun(
      caller.orgId,
      // The actor descriptor, so the service can apply `mayPerform("start", …)`: a session (human/agent — the agent is
      // refused above) or a scoped token, never a bare string.
      caller.actor,
      parsed.data,
      // A token holds no tenant permissions, so a run it starts can never export — the export seam fails closed on
      // an empty list. That is the intended consequence of a scoped credential: start and deliver, not exfiltrate.
      caller.kind === "session" ? caller.permissions : [],
    );
    if (!result.ok) return respondFailure(c, result);
    return answer(c, "startRun", projectRunView(result.value));
  });

  routes.get("/runs", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "reader", scope: "read", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowRunListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      // Invalid limit/cursor keep the shared named 400 codes; unknown legacy fields such as
      // `offset` (and invalid filters) are a plain bad request because the strict query refuses them.
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        try {
          parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
        } catch (cause) {
          return pageError(c, cause);
        }
      }
      return error(c, "Invalid run query", 400, "BAD_REQUEST");
    }
    if (caller.kind === "token") {
      if (parsed.data.workflowId && parsed.data.workflowId !== caller.workflowId) {
        return error(
          c,
          "Workflow token is for a different workflow",
          403,
          "WORKFLOW_WORKFLOW_MISMATCH",
        );
      }
      // Applied, not trusted to the caller: a token's list is its own workflow's, always.
      parsed.data.workflowId = caller.workflowId;
    }
    const filter = {
      ...(parsed.data.workflowId ? { workflowId: parsed.data.workflowId } : {}),
      ...(parsed.data.status ? { status: parsed.data.status } : {}),
    };
    let page: Awaited<ReturnType<typeof service.listRuns>>;
    try {
      const request = parsePageRequest<CursorPosition>(c, {
        codec: resolveCursorCodec(),
        kind: WORKFLOW_RUN_LIST_CURSOR_KIND,
        fingerprint: workflowRunListFingerprint(filter),
        defaultLimit: DEFAULT_PAGE_LIMIT,
        maxLimit: MAX_PAGE_LIMIT,
      });
      const position =
        request.position === null ? null : assertWorkflowRunCursorPosition(request.position);
      page = await service.listRuns(caller.orgId, filter, { limit: request.limit, position });
    } catch (cause) {
      return pageError(c, cause);
    }
    return answer(c, "runs", projectRunList(page));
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
   * The timeline alone (A3): an aggregate caller polls this between deliveries.
   *
   * `afterSeq` is exclusive so a poll returns what happened since the last one, and `limit` bounds the page — the
   * cursor is applied by the **store query**, not over a full history read in memory. `hasMore` says whether the
   * caller must ask again, which is what keeps a poll from silently truncating a busy run's history. An
   * `afterSeq` beyond the last event is an empty page (`hasMore: false`), not an error.
   */
  routes.get("/runs/:id/events", async (c) => {
    if (!service) return unavailable(c);
    const caller = await resolveWorkflowCaller(c, { session: "reader", scope: "read", tokens });
    if (caller instanceof Response) return caller;
    const parsed = workflowRunEventsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return error(c, "Invalid timeline query", 400, "BAD_REQUEST");
    const view = await runViewFor(c, service, caller, c.req.param("id"), {
      ...(parsed.data.afterSeq !== undefined ? { afterSeq: parsed.data.afterSeq } : {}),
      limit: parsed.data.limit,
    });
    if (view instanceof Response) return view;
    return answer(c, "runEvents", {
      runId: view.run.id,
      events: view.events.map(projectEvent),
      hasMore: view.hasMoreEvents,
    });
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
    const result = await service.cancelRun(caller.orgId, caller.actor, runId);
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
      workflowId: caller.kind === "token" ? caller.workflowId : null,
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
    return answer(c, "backlog", projectBacklog(await service.backlog(caller.orgId)));
  });

  /* -----------------------------------------------------------------------------------------------
   * Scoped tokens (session only: a credential that can mint credentials is not scoped)
   * --------------------------------------------------------------------------------------------- */

  routes.post("/tokens", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    if (!tokens) return tokenStoreUnavailable(c);
    const parsed = workflowTokenMintBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return error(c, "Invalid token request", 400, "BAD_REQUEST");

    /**
     * The workflow must exist in this tenant before a credential is issued for it.
     *
     * Without this, a minted token names a workflow that can never run: its owner learns at the first `startRun`
     * (404) instead of at the mint. The name is the definition's identity, so the definitions list is the judge —
     * any status counts, because an operator may mint before publishing and publishing later must not invalidate the
     * credential.
     */
    const workflow = await service.getWorkflow(caller.orgId, parsed.data.workflowId);
    if (!workflow) {
      return error(c, "No workflow with that id exists in this tenant", 422, "UNPROCESSABLE");
    }

    const ttlMs =
      parsed.data.ttlMinutes === undefined
        ? undefined
        : Math.min(
            Math.max(parsed.data.ttlMinutes * 60_000, WORKFLOW_TOKEN_MIN_TTL_MS),
            WORKFLOW_TOKEN_MAX_TTL_MS,
          );
    const minted = await withTokenStore(c, "mint", () =>
      tokens.mint({
        orgId: caller.orgId,
        workflowId: parsed.data.workflowId,
        createdBy: caller.userId,
        ...(parsed.data.scopes ? { scopes: parsed.data.scopes } : {}),
        ...(ttlMs !== undefined ? { ttlMs } : {}),
      }),
    );
    if (minted instanceof Response) return minted;
    await recordWorkflowTokenAudit(audit, {
      orgId: caller.orgId,
      action: "workflow.token.minted",
      actorId: caller.userId,
      tokenId: minted.record.id,
      workflowId: minted.record.workflowId,
      scopes: [...minted.record.scopes],
      expiresAt: minted.record.expiresAt,
      ...(currentRequestId() ? { requestId: currentRequestId() as string } : {}),
    });
    return answer(c, "mintToken", {
      id: minted.record.id,
      orgId: minted.record.orgId,
      workflowId: minted.record.workflowId,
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
    const parsed = workflowTokenListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        try {
          parsePageQuery(c, { defaultLimit: DEFAULT_PAGE_LIMIT, maxLimit: MAX_PAGE_LIMIT });
        } catch (cause) {
          return pageError(c, cause);
        }
      }
      return error(c, "Invalid token query", 400, "BAD_REQUEST");
    }
    try {
      let limit = parsed.data.limit;
      let position: ReturnType<typeof assertWorkflowTokenCursorPosition> | null = null;
      if (parsed.data.cursor !== undefined) {
        const request = parsePageRequest<CursorPosition>(c, {
          codec: resolveCursorCodec(),
          kind: WORKFLOW_TOKEN_LIST_CURSOR_KIND,
          fingerprint: workflowTokenListFingerprint(),
          defaultLimit: DEFAULT_PAGE_LIMIT,
          maxLimit: MAX_PAGE_LIMIT,
        });
        limit = request.limit;
        position =
          request.position === null ? null : assertWorkflowTokenCursorPosition(request.position);
      }
      const listed = await withTokenStore(c, "list", () =>
        tokens.list(caller.orgId, { limit, position }),
      );
      if (listed instanceof Response) return listed;
      return answer(c, "tokens", {
        items: listed.items.map((row) => ({
          id: row.id,
          orgId: row.orgId,
          workflowId: row.workflowId,
          scopes: row.scopes,
          createdBy: row.createdBy,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
          revokedAt: row.revokedAt,
        })),
        nextCursor: listed.nextCursor,
      });
    } catch (cause) {
      return pageError(c, cause);
    }
  });

  routes.delete("/tokens/:id", async (c) => {
    const caller = await sessionCaller(c, "writer");
    if (caller instanceof Response) return caller;
    if (!tokens) return tokenStoreUnavailable(c);
    const id = c.req.param("id");
    const revoked = await withTokenStore(c, "revoke", () => tokens.revoke(caller.orgId, id));
    if (revoked instanceof Response) return revoked;
    if (!revoked) return notFound(c, "Workflow token not found");
    await recordWorkflowTokenAudit(audit, {
      orgId: caller.orgId,
      action: "workflow.token.revoked",
      actorId: caller.userId,
      tokenId: id,
      workflowId: revoked.workflowId,
      scopes: [...revoked.scopes],
      ...(revoked.revokedAt ? { expiresAt: revoked.expiresAt } : {}),
      ...(currentRequestId() ? { requestId: currentRequestId() as string } : {}),
    });
    return answer(c, "revokeToken", { ...revoked, id });
  });

  /**
   * The one-parameter workflow read is registered **last**: Hono matches in registration order, so declaring it
   * beside the other authoring routes would shadow every later single-segment GET (`/runs`, `/backlog`, `/tokens`).
   */
  routes.get("/:workflowId", async (c) => {
    if (!service) return unavailable(c);
    const caller = await sessionCaller(c, "definition-reader");
    if (caller instanceof Response) return caller;
    const view = await service.getWorkflow(caller.orgId, c.req.param("workflowId"));
    if (!view) return notFound(c, "Workflow not found");
    return answer(c, "workflow", projectWorkflow(view));
  });

  return routes;
}
