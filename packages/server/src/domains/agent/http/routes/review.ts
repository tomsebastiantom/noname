import { hasPermission, type PermissionKey } from "@noname/auth";
import {
  type AgentActorDto,
  type AgentDraftKind,
  type AgentReviewQueueCounts,
  type AgentReviewQueueSection,
  agentAuthorityQuerySchema,
  agentAuthoritySummaryDtoSchema,
  agentCatalogueEntry,
  agentDisplayName,
  agentReviewQueueCountsSchema,
  agentReviewQueuePageSchema,
  agentReviewQueueQuerySchema,
  agentReviewRequestDtoSchema,
  agentReviewRequestInputSchema,
  agentRunDraftApplyInputSchema,
  agentRunDraftApplyResultDtoSchema,
  agentRunReviewDtoSchema,
  agentToolEffect,
  unresolvedAgentActor,
} from "@noname/contracts";
import type { Hono } from "hono";
import type { UserIdentityResolver } from "../../../../kernel/auth/user-identity";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import { pageFromRows, parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { noteSwallowed } from "../../../../platform/swallowed";
import { requireAuthenticatedActor } from "../../../auth/http/middleware";
import { resolveAgentActor, resolveAgentActors } from "../../actor-identity";
import type { AgentRegistryStorage } from "../../adapters/registry-postgres";
import { resolveRunAuthority } from "../../authority";
import type { AgentDraftDTO } from "../../draft/ports";
import type { AgentDraftService } from "../../draft/service";
import { canPreviewAgentPage, canPublishAgentPage } from "../../page-publish";
import {
  AGENT_REVIEW_QUEUE_CURSOR_KIND,
  type AgentReviewQueueCursorPosition,
  agentCursorCodec,
  agentReviewQueueFingerprint,
  assertAgentListCursorPosition,
} from "../../pagination";
import type {
  AgentReviewQueueCandidate,
  AgentReviewRequestDTO,
  AgentService,
  AgentTaskStorage,
} from "../../ports";
import type { AgentReviewRequestedHook } from "../../review-notify";
import { canReviewAgentTask, canReviewAgentWork } from "../../task-review-guard";
import { wireAudit } from "../../wire-actors";
import { wireDraft } from "../../wire-drafts";
import { auditFor, type DraftRouteAuth, requireDraftAccess } from "./drafts";

/**
 * AR-AA1 draft review/apply and authority APIs (RFC §7, §8.1, §8.3).
 *
 * Authorization is always the viewer's own: the review gate decides who may approve/reject, the
 * draft-kind human permission decides who may apply, and apply is attributed to the reviewer by
 * the existing draft service evidence. Nothing here writes run authority, budgets or the
 * starter's grant (I2). A different person applies with their own permission as themselves.
 */
export interface AgentReviewRouteDeps {
  service: AgentService;
  registryStorage: AgentRegistryStorage;
  taskStorage: AgentTaskStorage;
  draftService: AgentDraftService;
  now?: () => Date;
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
  /** AR-AA-NOTIFY: best-effort reviewer notification after the request row and audit commit. */
  onReviewRequested?: AgentReviewRequestedHook;
  /** Whether the composition root wired the one-action page publisher. */
  pagePublishEnabled?: boolean;
  /** Tenant settings, for resolving a content draft with no explicit locale to the tenant default. */
  tenantSettings?: {
    get(orgId: string): Promise<{ defaultLocale?: string | null } | null>;
  };
  /** Resolves the acting user's human label for the authority line (same directory the registry uses). */
  identity: UserIdentityResolver;
  /** Shared opaque cursor codec; absent resolves the env-configured codec lazily. */
  cursorCodec?: import("../../../../kernel/http/pagination").CursorCodec;
}

function draftOperation(draft: AgentDraftDTO): string {
  const value = draft.payload.operation;
  return typeof value === "string" && value.trim() ? value.trim() : "create";
}

function draftTarget(draft: AgentDraftDTO): string | null {
  for (const key of ["documentId", "layoutId", "templateName", "contentType", "key"]) {
    const value = draft.payload[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

function optionalField(draft: AgentDraftDTO, key: string): string | null {
  const value = draft.payload[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function appliedByActorIds(drafts: readonly AgentDraftDTO[]): string[] {
  return drafts.flatMap((draft) =>
    draft.appliedBy && draft.appliedBy.actorType === "human" ? [draft.appliedBy.actorId] : [],
  );
}

/**
 * Sources the run actually recorded: an explicit `input.sources` list, then document ids from the
 * run's recorded steps. Null when the run recorded neither; the client says so instead of inventing.
 */
function reviewSources(task: {
  input: Record<string, unknown>;
  output: Record<string, unknown> | null;
}) {
  const values: string[] = [];
  const declared = task.input.sources;
  if (Array.isArray(declared)) {
    for (const value of declared) {
      if (typeof value === "string" && value.trim()) values.push(value.trim());
    }
  }
  if (values.length === 0) {
    const steps = task.output && Array.isArray(task.output.steps) ? task.output.steps : [];
    for (const step of steps) {
      if (!step || typeof step !== "object") continue;
      const ids = (step as { documentIds?: unknown }).documentIds;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) {
        if (typeof id === "string" && id.trim()) values.push(id.trim());
      }
    }
  }
  return values.length > 0 ? [...new Set(values)] : null;
}

function reviewRequestDto(request: AgentReviewRequestDTO, requestedBy: AgentActorDto) {
  return {
    id: request.id,
    runId: request.runId,
    draftIds: request.draftIds,
    requestedBy,
    requestedAt: request.requestedAt.toISOString(),
    status: request.status,
    note: request.note,
  };
}

interface ClassifiedReviewQueueEntry {
  candidate: AgentReviewQueueCandidate;
  canReview: boolean;
  section: AgentReviewQueueSection;
}

/** Internal keyset batch size for the scanner/counts read; wire pages still cap at 100. */
const REVIEW_QUEUE_SCAN_BATCH = 100;

function isOpenDraftStatus(status: AgentDraftDTO["status"]): boolean {
  return status === "draft" || status === "approved";
}

/**
 * The one draft-kind apply predicate: a reviewer may apply this kind when the deployment maps the
 * kind to a human permission and the viewer holds it. The section classifier and the per-draft
 * `canApply` projection both call this.
 */
function canApplyDraftKind(
  draftService: AgentDraftService,
  kind: AgentDraftKind,
  permissions: readonly PermissionKey[],
): boolean {
  const permission = draftService.permissionFor(kind);
  return permission !== null && hasPermission(permissions, permission);
}

/**
 * Classify one open request for this viewer. This is the one place that decides visibility,
 * resolved-in-substance exclusion and the queue section; the page scanner and the counts route
 * both use it. Full task/draft projections are loaded only for the page's confirmed rows.
 */
function classifyReviewQueueCandidate(
  candidate: AgentReviewQueueCandidate,
  viewer: DraftRouteAuth,
  draftService: AgentDraftService,
): ClassifiedReviewQueueEntry | null {
  const run = candidate.run;
  if (!run) return null;
  const canReview = canReviewAgentWork({
    permissions: viewer.permissions,
    registeredAgentId: run.registeredAgentId,
    agentOwnerUserId: candidate.agentOwnerUserId,
    userId: viewer.userId,
  });
  const starter = run.createdBy?.actorType === "human" && run.createdBy.actorId === viewer.userId;
  // A viewer with no review gate sees only requests for runs they started.
  if (!canReview && !starter) return null;
  const openDrafts = candidate.selectedDrafts.filter((draft) => isOpenDraftStatus(draft.status));
  // All-terminal drafts are resolved in substance even if the request row still reads open.
  if (openDrafts.length === 0) return null;
  const needsMyReview = canReview && openDrafts.some((draft) => draft.status === "draft");
  const canApplyEveryOpenDraft = openDrafts.every((draft) =>
    canApplyDraftKind(draftService, draft.kind, viewer.permissions),
  );
  const readyToApply =
    !needsMyReview &&
    canReview &&
    openDrafts.every((draft) => draft.status === "approved") &&
    canApplyEveryOpenDraft;
  const section: AgentReviewQueueSection = needsMyReview
    ? "needs_my_review"
    : readyToApply
      ? "ready_to_apply"
      : "waiting_on_someone_else";
  return { candidate, canReview, section };
}

interface ReviewQueueScanner {
  next(): Promise<ClassifiedReviewQueueEntry | null>;
}

/**
 * Keyset scanner over the lightweight candidate port. One store read fetches at most
 * `REVIEW_QUEUE_SCAN_BATCH + 1` rows after the position; hidden/resolved rows are skipped while
 * advancing the scan position, so a page can be filled without ever loading the whole backlog in
 * one read. The position handed to the store is the exact cursor position of the last scanned row.
 */
function createReviewQueueScanner(
  taskStorage: AgentTaskStorage,
  draftService: AgentDraftService,
  orgId: string,
  viewer: DraftRouteAuth,
  initialPosition: AgentReviewQueueCursorPosition | null,
): ReviewQueueScanner {
  let position = initialPosition;
  let exhausted = false;
  const buffer: ClassifiedReviewQueueEntry[] = [];

  async function fill(): Promise<void> {
    if (exhausted) return;
    const batch = await taskStorage.listReviewQueueCandidates(orgId, {
      limit: REVIEW_QUEUE_SCAN_BATCH,
      position,
    });
    if (batch.length === 0) {
      exhausted = true;
      return;
    }
    for (const candidate of batch) {
      const entry = classifyReviewQueueCandidate(candidate, viewer, draftService);
      if (entry) buffer.push(entry);
    }
    if (batch.length < REVIEW_QUEUE_SCAN_BATCH + 1) {
      exhausted = true;
    } else {
      const last = batch[batch.length - 1]!;
      position = [last.cursorRequestedAt, last.request.id];
    }
  }

  return {
    async next() {
      while (buffer.length === 0 && !exhausted) await fill();
      return buffer.shift() ?? null;
    },
  };
}

/**
 * Whole-queue counts for one viewer. This intentionally scans every visible open request through
 * the lightweight candidate port (no task/draft projection or diffs), the same exception recorded
 * in the pagination decision: exact counts cannot be a page-local value.
 */
async function countReviewQueue(
  taskStorage: AgentTaskStorage,
  draftService: AgentDraftService,
  orgId: string,
  viewer: DraftRouteAuth,
): Promise<AgentReviewQueueCounts> {
  const scanner = createReviewQueueScanner(taskStorage, draftService, orgId, viewer, null);
  const counts: AgentReviewQueueCounts = {
    needsMyReview: 0,
    waitingOnSomeoneElse: 0,
    readyToApply: 0,
    actionable: 0,
  };
  for (let entry = await scanner.next(); entry !== null; entry = await scanner.next()) {
    if (entry.section === "needs_my_review") counts.needsMyReview += 1;
    else if (entry.section === "ready_to_apply") counts.readyToApply += 1;
    else counts.waitingOnSomeoneElse += 1;
  }
  counts.actionable = counts.needsMyReview + counts.readyToApply;
  return counts;
}

export function registerAgentReviewRoutes(routes: Hono, deps: AgentReviewRouteDeps): void {
  const { service, registryStorage, taskStorage, draftService } = deps;
  const now = deps.now ?? (() => new Date());

  const auditEvent = async (input: {
    orgId: string;
    action: string;
    subjectType: string;
    subjectId: string;
    actorId?: string;
    reason?: string;
    idempotencyKey?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> => {
    if (!deps.audit) return;
    try {
      await deps.audit({ ...input, actorType: "human" });
    } catch (cause) {
      noteSwallowed("agent.review.audit", cause);
    }
  };

  /** Project one draft for a viewer: action flags are the viewer's own gates, never role names. */
  async function reviewDraftFor(
    orgId: string,
    draft: AgentDraftDTO,
    viewer: DraftRouteAuth,
    canReview: boolean,
    actors?: ReadonlyMap<string, AgentActorDto>,
  ) {
    const permission = draftService.permissionFor(draft.kind);
    let diff = null;
    try {
      const reviewed = await draftService.review(orgId, draft.id);
      diff = reviewed.diff ?? null;
    } catch (cause) {
      noteSwallowed("agent.review.diff", cause);
    }
    let validated = false;
    if (permission !== null) {
      try {
        validated = await draftService.validate(orgId, draft.id);
      } catch (cause) {
        noteSwallowed("agent.review.validate", cause);
        validated = false;
      }
    }
    const applyableStatus = isOpenDraftStatus(draft.status);
    let appliedBy = null;
    if (draft.appliedBy) {
      const resolvedActors =
        actors ??
        (await resolveAgentActors(
          deps.identity,
          orgId,
          draft.appliedBy.actorType === "human" ? [draft.appliedBy.actorId] : [],
          { userId: viewer.userId, permissions: [...viewer.permissions] },
        ));
      appliedBy = wireAudit(draft.appliedBy, resolvedActors);
    }
    return {
      id: draft.id,
      kind: draft.kind,
      operation: draftOperation(draft),
      status: draft.status,
      validated,
      summary: draft.summary,
      appliedRef: draft.appliedRef,
      title: optionalField(draft, "title"),
      locale: optionalField(draft, "locale"),
      target: draftTarget(draft),
      applyPermission: permission,
      canApprove: canReview && draft.status === "draft",
      canApply:
        canReview &&
        canApplyDraftKind(draftService, draft.kind, viewer.permissions) &&
        applyableStatus,
      createdAt: draft.createdAt.toISOString(),
      appliedBy,
      diff: diff as never,
    };
  }

  async function listRunDrafts(
    orgId: string,
    taskId: string,
    viewer: DraftRouteAuth,
    canReview: boolean,
  ) {
    const items = await draftService.listAllForTask(orgId, taskId);
    const actors = await resolveAgentActors(deps.identity, orgId, appliedByActorIds(items), {
      userId: viewer.userId,
      permissions: [...viewer.permissions],
    });
    const drafts = [];
    for (const draft of items) {
      drafts.push(await reviewDraftFor(orgId, draft, viewer, canReview, actors));
    }
    return drafts;
  }

  // RFC §8.1: the server-computed authority ceiling. The client renders the start action from
  // this, never from role names or a hidden tool list.
  routes.get("/authority", async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
    const parsed = agentAuthorityQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agentType",
        issue?.message ?? "agentType is required",
      );
    }
    const entry = agentCatalogueEntry(parsed.data.agentType);
    if (!entry) {
      throw new ValidationError("agentType", `unknown agent type: ${parsed.data.agentType}`);
    }
    const verticalPermissions =
      (actor as { verticalPermissions?: readonly string[] }).verticalPermissions ?? [];
    const authority = resolveRunAuthority({
      agentType: entry.type,
      allowedTools: entry.tools,
      catalogueTools: entry.tools,
      actor: { permissions: actor.permissions, verticalPermissions },
      channel: "internal",
    });
    const canApply: Record<string, boolean> = {};
    const cannot: Array<{ kind: string; reason: string }> = [];
    for (const kind of entry.draftKinds) {
      const permission = draftService.permissionFor(kind);
      const allowed = permission !== null && hasPermission(actor.permissions, permission);
      canApply[kind] = allowed;
      if (!allowed) {
        cannot.push({
          kind,
          reason: permission
            ? `requires ${permission}`
            : `applying a ${kind} draft is not wired on this deployment`,
        });
      }
    }
    if (authority.allowedTools.length === 0) {
      cannot.push({
        kind: "start",
        reason: "none of this agent's tools are within your permissions",
      });
    }
    const canPropose = authority.allowedTools.some((tool) => agentToolEffect(tool) === "propose");
    const orgId = getOrgId(c);
    // The authority line names the person running the agent, not their opaque IdP id.
    const authorityActor = await resolveAgentActor(deps.identity, orgId, actor.userId, {
      userId: actor.userId,
      permissions: actor.permissions,
    });
    return ok(
      c,
      parseWire(
        agentAuthoritySummaryDtoSchema,
        {
          agentType: entry.type,
          actor: authorityActor,
          allowedTools: authority.allowedTools,
          canPropose,
          canApply,
          cannot,
        },
        "agent authority",
      ),
    );
  });

  // RFC §8.3: grouped run review (all drafts of a run in one read).
  routes.get("/runs/:runId/review", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const task = await service.get(orgId, c.req.param("runId"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const reviewer = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    const starter = task.createdBy?.actorId === auth.userId;
    if (!reviewer && !starter) return c.json({ error: "Forbidden" }, 403);
    const drafts = await listRunDrafts(orgId, task.id, auth, reviewer);
    let defaultLocale: string | null | undefined;
    if (deps.tenantSettings && task.input.pageAddress !== undefined) {
      try {
        defaultLocale = (await deps.tenantSettings.get(orgId))?.defaultLocale;
      } catch (cause) {
        noteSwallowed("agent.review.page-locale", cause);
      }
    }
    const applyable = drafts.filter(
      (draft) => draft.status === "draft" || draft.status === "approved",
    );
    const canApplyAll = applyable.length > 0 && applyable.every((draft) => draft.canApply);
    const canPublishPage = canPublishAgentPage({
      task,
      drafts,
      permissions: auth.permissions,
      canReview: reviewer,
      enabled: deps.pagePublishEnabled === true,
      defaultLocale,
    });
    const canPreviewPage = canPreviewAgentPage({
      task,
      drafts,
      permissions: auth.permissions,
      enabled: deps.pagePublishEnabled === true,
      defaultLocale,
    });
    const open = await taskStorage.findOpenReviewRequest(orgId, task.id);
    const requestedBy = open
      ? await resolveAgentActor(deps.identity, orgId, open.requestedBy, {
          userId: auth.userId,
          permissions: auth.permissions,
        })
      : null;
    return ok(
      c,
      parseWire(
        agentRunReviewDtoSchema,
        {
          run: { id: task.id, status: task.status },
          drafts,
          canApplyAll,
          canPublishPage,
          canPreviewPage,
          review: {
            requested: open !== null,
            requestId: open?.id ?? null,
            status: open?.status ?? null,
            requestedBy,
            requestedAt: iso(open?.requestedAt),
            note: open?.note ?? null,
          },
        },
        "agent run review",
      ),
    );
  });

  // RFC §8.3: batch apply. The review gate and every draft-kind permission are checked BEFORE
  // any draft is approved/applied; one forbidden kind means 403 and none are touched. The apply
  // is the human draft service with the reviewer's own audit (no agent session).
  routes.post("/runs/:runId/drafts/apply", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsedBody = agentRunDraftApplyInputSchema.safeParse(
      await c.req.json().catch(() => null),
    );
    if (!parsedBody.success) {
      const issue = parsedBody.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "draftIds",
        issue?.message ?? "draftIds are required",
      );
    }
    const task = await service.get(orgId, c.req.param("runId"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const reviewer = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    if (!reviewer) {
      throw new DomainError(
        "Reviewing and applying a run's drafts requires the review gate",
        "FORBIDDEN",
        403,
      );
    }
    const draftIds = [...new Set(parsedBody.data.draftIds)];
    const drafts: AgentDraftDTO[] = [];
    for (const draftId of draftIds) {
      const draft = await draftService.get(orgId, draftId);
      if (!draft || draft.taskId !== task.id) {
        // A draft of another run/org is not found from this run's surface.
        return c.json({ error: "Not found" }, 404);
      }
      drafts.push(draft);
    }
    // Pre-check every kind permission before applying any draft.
    for (const draft of drafts) {
      const kind = draft.kind as AgentDraftKind;
      const permission = draftService.permissionFor(kind);
      if (permission === null) {
        throw new DomainError(
          `Applying a ${kind} draft is not wired on this deployment`,
          "SERVICE_UNAVAILABLE",
          503,
          { kind },
        );
      }
      if (!hasPermission(auth.permissions, permission)) {
        throw new DomainError(`Applying a ${kind} draft requires ${permission}`, "FORBIDDEN", 403, {
          kind,
          permission,
        });
      }
    }
    const audit = auditFor(auth);
    const results: Array<{
      draftId: string;
      ok: boolean;
      draft: AgentDraftDTO | null;
      error: string | null;
    }> = [];
    for (const draft of drafts) {
      try {
        let current = draft;
        if (current.status === "draft") {
          current = await draftService.approve(orgId, current.id, auth, audit);
        }
        const applied = await draftService.apply(orgId, current.id, auth, audit, {});
        results.push({ draftId: draft.id, ok: true, draft: applied, error: null });
      } catch (cause) {
        results.push({
          draftId: draft.id,
          ok: false,
          draft: null,
          // Never surface a raw storage/service exception to the client: map to the domain error's
          // public message or a fixed message.
          error: cause instanceof DomainError ? cause.message : "The draft could not be applied",
        });
      }
    }
    await auditEvent({
      orgId,
      action: "agent.run.drafts.applied",
      subjectType: "agent_task",
      subjectId: task.id,
      actorId: auth.userId,
      metadata: {
        runId: task.id,
        results: results.map((result) => ({
          draftId: result.draftId,
          ok: result.ok,
        })),
      },
    });
    // When every draft of the run is terminal, resolve its open review request.
    try {
      const remaining = await draftService.listAllForTask(orgId, task.id);
      const allTerminal = remaining.every(
        (draft) => draft.status === "applied" || draft.status === "rejected",
      );
      if (allTerminal) await taskStorage.resolveReviewRequestsForRun(orgId, task.id);
    } catch (cause) {
      noteSwallowed("agent.review.resolve", cause);
    }
    const wiredResults = [];
    for (const result of results) {
      wiredResults.push({
        ...result,
        draft: result.draft ? await wireDraft(result.draft, orgId, deps.identity, auth) : null,
      });
    }
    return ok(
      c,
      parseWire(
        agentRunDraftApplyResultDtoSchema,
        { results: wiredResults },
        "agent run draft apply",
      ),
    );
  });

  // RFC §8.3: request review of a draft set. Same gates; no assignment/quorum; never changes run
  // authority. The open request is the queue item and the audit event is the notification seam.
  routes.post("/runs/:runId/request-review", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsedBody = agentReviewRequestInputSchema.safeParse(
      await c.req.json().catch(() => ({})),
    );
    if (!parsedBody.success) {
      const issue = parsedBody.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "request",
        issue?.message ?? "Invalid request-review body",
      );
    }
    const task = await service.get(orgId, c.req.param("runId"));
    if (!task) return c.json({ error: "Not found" }, 404);
    const reviewer = await canReviewAgentTask(
      registryStorage,
      orgId,
      task,
      auth.userId,
      auth.permissions,
    );
    const starter = task.createdBy?.actorId === auth.userId;
    if (!reviewer && !starter) return c.json({ error: "Forbidden" }, 403);
    const items = await draftService.listAllForTask(orgId, task.id);
    const byId = new Map(items.map((draft) => [draft.id, draft]));
    const requestedIds = parsedBody.data.draftIds ?? items.map((draft) => draft.id);
    const draftIds = [...new Set(requestedIds)].filter((id) => byId.has(id));
    if (requestedIds.length > 0 && draftIds.length !== new Set(requestedIds).size) {
      throw new ValidationError("draftIds", "every draftId must belong to this run");
    }
    if (draftIds.length === 0) {
      throw new ValidationError("draftIds", "this run has no drafts to review");
    }
    // AR-AA-NOTIFY: notify only when this POST opens a new request. The inbox unique index is the
    // concurrency guarantee; this pre-read is the cheaper semantic guard for re-requests (which
    // edit the open row without re-notifying).
    const hadOpenReviewRequest = (await taskStorage.findOpenReviewRequest(orgId, task.id)) !== null;
    // Race-safe upsert: one open request per run (partial unique index). Re-requesting updates
    // the draft set/note instead of silently ignoring the new selection.
    const request = await taskStorage.createReviewRequest(orgId, {
      runId: task.id,
      draftIds,
      requestedBy: auth.userId,
      note: parsedBody.data.note ?? null,
      requestedAt: now(),
    });
    await auditEvent({
      orgId,
      action: "agent.review.requested",
      subjectType: "agent_run",
      subjectId: task.id,
      actorId: auth.userId,
      ...(parsedBody.data.note ? { reason: parsedBody.data.note } : {}),
      idempotencyKey: `agent.review.requested:${request.id}:${request.requestedAt.toISOString()}`,
      metadata: { runId: task.id, draftIds: request.draftIds, requestId: request.id },
    });
    // The request is durable now, so notifying is best-effort. A missing or failing hook must not
    // turn a committed review request into an error the requester would retry.
    if (!hadOpenReviewRequest && deps.onReviewRequested) {
      try {
        await deps.onReviewRequested({
          orgId,
          runId: task.id,
          requestId: request.id,
          requestedBy: request.requestedBy,
          requestedAt: request.requestedAt,
          note: request.note,
          taskPrompt: task.prompt,
          registeredAgentId: task.registeredAgentId ?? null,
          drafts: draftIds.map((id) => ({ kind: byId.get(id)?.kind ?? "unknown" })),
        });
      } catch (cause) {
        noteSwallowed("agent.review-notify", cause);
      }
    }
    return ok(
      c,
      parseWire(
        agentReviewRequestDtoSchema,
        reviewRequestDto(
          request,
          await resolveAgentActor(deps.identity, orgId, request.requestedBy, {
            userId: auth.userId,
            permissions: auth.permissions,
          }),
        ),
        "review request",
      ),
    );
  });

  // Whole-queue counts for the viewer. Every open request they can see is classified from the
  // lightweight candidate read; no full task/draft projection or diff is computed here.
  routes.get("/reviews/counts", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const counts = await countReviewQueue(taskStorage, draftService, orgId, auth);
    return ok(c, parseWire(agentReviewQueueCountsSchema, counts, "review queue counts"));
  });

  // RFC §8.3: reviewer queue — open requests projected per viewer. A reviewer sees requests they
  // may review; a run starter without the review gate sees only their own runs as "waiting on
  // someone else" (they can already read those runs), never another person's work. The cursor is
  // a position in the viewer-filtered queue, so hidden rows never shorten or skip a page.
  routes.get("/reviews", async (c) => {
    const auth = await requireDraftAccess(c);
    if (auth instanceof Response) return auth;
    const orgId = getOrgId(c);
    const parsedQuery = agentReviewQueueQuerySchema.safeParse(c.req.query());
    if (!parsedQuery.success) {
      if (
        parsedQuery.error.issues.some(
          (issue) => issue.path[0] === "limit" || issue.path[0] === "cursor",
        )
      ) {
        parsePageQuery(c, { defaultLimit: 50, maxLimit: 100 });
      }
      const issue = parsedQuery.error.issues[0];
      throw new ValidationError(
        issue?.path.join(".") || "agent reviews query",
        issue?.message ?? "Invalid agent reviews query",
      );
    }
    const fingerprint = agentReviewQueueFingerprint(auth.userId);
    let limit = parsedQuery.data.limit;
    let position: AgentReviewQueueCursorPosition | null = null;
    if (parsedQuery.data.cursor !== undefined) {
      const request = parsePageRequest<AgentReviewQueueCursorPosition>(c, {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_REVIEW_QUEUE_CURSOR_KIND,
        fingerprint,
        defaultLimit: 50,
        maxLimit: 100,
      });
      limit = request.limit;
      position = request.position === null ? null : assertAgentListCursorPosition(request.position);
    }
    const scanner = createReviewQueueScanner(taskStorage, draftService, orgId, auth, position);
    const confirmed: Array<{
      entry: ClassifiedReviewQueueEntry;
      task: NonNullable<Awaited<ReturnType<AgentTaskStorage["findById"]>>>;
      selected: AgentDraftDTO[];
    }> = [];
    // Confirm full rows before choosing the page: a row that became terminal or lost its run
    // between classification and projection is skipped here, and the scanner keeps filling so the
    // returned page stays full and its cursor boundary is always the last returned row.
    while (confirmed.length < limit + 1) {
      const entry = await scanner.next();
      if (entry === null) break;
      const task = await taskStorage.findById(orgId, entry.candidate.request.runId);
      if (!task) continue;
      const items = await draftService.listAllForTask(orgId, task.id);
      const wanted = new Set(entry.candidate.request.draftIds);
      const selected = items.filter((draft) => wanted.has(draft.id));
      if (!selected.some((draft) => isOpenDraftStatus(draft.status))) continue;
      confirmed.push({ entry, task, selected });
    }
    const page = pageFromRows(
      confirmed,
      limit,
      (item) => [item.entry.candidate.cursorRequestedAt, item.entry.candidate.request.id] as const,
      {
        codec: deps.cursorCodec ?? agentCursorCodec(),
        kind: AGENT_REVIEW_QUEUE_CURSOR_KIND,
        fingerprint,
      },
    );
    const pageEntries = page.items;
    // One directory resolution covers the page's requesters and every human applier on its drafts.
    const actorIds = [
      ...pageEntries.map((item) => item.entry.candidate.request.requestedBy),
      ...pageEntries.flatMap((item) => appliedByActorIds(item.selected)),
    ];
    const actors = await resolveAgentActors(deps.identity, orgId, actorIds, auth);
    const agentRows = new Map<string, Awaited<ReturnType<typeof registryStorage.findById>>>();
    const reviews = [];
    for (const { entry, task, selected } of pageEntries) {
      const { candidate, canReview, section } = entry;
      const request = candidate.request;
      const drafts = [];
      for (const draft of selected) {
        drafts.push(await reviewDraftFor(orgId, draft, auth, canReview, actors));
      }
      const openDrafts = drafts.filter((draft) => isOpenDraftStatus(draft.status));
      const applyable = openDrafts;
      const firstDraft = selected[0];
      // Resolve the id the row actually presents: a run may predate the task-level link while its
      // drafts still carry the registered agent. The name must resolve from that same id.
      const effectiveAgentId = task.registeredAgentId ?? firstDraft?.registeredAgentId ?? null;
      let agentRow: Awaited<ReturnType<typeof registryStorage.findById>> = null;
      if (effectiveAgentId) {
        if (agentRows.has(effectiveAgentId)) {
          agentRow = agentRows.get(effectiveAgentId) ?? null;
        } else {
          try {
            agentRow = await registryStorage.findById(orgId, effectiveAgentId);
          } catch (cause) {
            noteSwallowed("agent.review.provenance", cause);
            agentRow = null;
          }
          agentRows.set(effectiveAgentId, agentRow);
        }
      }
      reviews.push({
        id: request.id,
        runId: request.runId,
        runStatus: task.status,
        requestedBy: actors.get(request.requestedBy) ?? unresolvedAgentActor(request.requestedBy),
        requestedAt: request.requestedAt.toISOString(),
        note: request.note,
        drafts,
        canReview,
        canApplyAll: applyable.length > 0 && applyable.every((draft) => draft.canApply),
        section,
        provenance: {
          agentId: effectiveAgentId,
          agentName: agentRow ? agentDisplayName(agentRow) : null,
          agentType: agentRow?.agentType ?? firstDraft?.agentType ?? null,
          model: task.model,
          sources: reviewSources(task),
        },
      });
    }
    return ok(
      c,
      parseWire(
        agentReviewQueuePageSchema,
        { items: reviews, nextCursor: page.nextCursor },
        "review queue",
      ),
    );
  });
}
