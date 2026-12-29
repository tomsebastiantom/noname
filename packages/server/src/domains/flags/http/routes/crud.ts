import { PERMISSIONS } from "@noname/auth";
import {
  evaluationListQuerySchema,
  FLAG_LIST_DEFAULT_LIMIT,
  FLAG_LIST_MAX_LIMIT,
  flagCountQuerySchema,
  flagHistoryQuerySchema,
  flagListQuerySchema,
  flagPreviewInputSchema,
  flagsRouteTable,
  publicFlagListQuerySchema,
  resourceOwnerInputSchema,
} from "@noname/contracts";
import type { Hono } from "hono";
import { ValidationError } from "../../../../kernel/errors/domain-error";
import {
  type CursorPosition,
  parsePageQuery,
  parsePageRequest,
} from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { created, ok } from "../../../../kernel/http/respond";
import { getOrgId, getUserId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import {
  assertEvaluationCursorPosition,
  assertFlagCursorPosition,
  FLAG_EVALUATIONS_CURSOR_KIND,
  FLAG_LIST_CURSOR_KIND,
  FLAG_REVISIONS_CURSOR_KIND,
  flagCursorCodec,
  flagEvaluationFingerprint,
  flagListFingerprint,
  flagRevisionFingerprint,
  PUBLIC_FLAG_LIST_CURSOR_KIND,
  publicFlagListFingerprint,
  assertRevisionCursorPosition,
} from "../../pagination";
import type {
  CreateFlagInput,
  EvaluationFilters,
  FlagFilters,
  FlagRevisionAction,
  FlagRevisionFilters,
  FlagStatus,
  FlagType,
  HistoryActor,
  UpdateFlagInput,
} from "../../ports";
import type { FlagRouteDeps } from "./deps";

const LIST_PAGE = {
  defaultLimit: FLAG_LIST_DEFAULT_LIMIT,
  maxLimit: FLAG_LIST_MAX_LIMIT,
} as const;

function flagFiltersFromQuery(data: {
  status?: FlagStatus;
  type?: FlagType;
  schemaId?: string;
  q?: string;
}): FlagFilters {
  const q = data.q?.trim();
  return {
    ...(data.status !== undefined ? { status: data.status } : {}),
    ...(data.type !== undefined ? { type: data.type } : {}),
    ...(data.schemaId !== undefined
      ? { schemaId: data.schemaId === "" ? null : data.schemaId }
      : {}),
    ...(q ? { q } : {}),
  };
}

/** Re-raise page-field failures with their named codes and other domain failures as ValidationError. */
function rejectQuery(
  c: Parameters<typeof parsePageQuery>[0],
  issues: readonly { path: PropertyKey[]; message: string }[],
  label: string,
): never {
  if (issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")) {
    parsePageQuery(c, LIST_PAGE);
  }
  const issue = issues[0];
  throw new ValidationError(issue?.path.join(".") || label, issue?.message ?? `Invalid ${label}`);
}

export function registerFlagCrudRoutes(routes: Hono, deps: FlagRouteDeps): void {
  const { service } = deps;
  const cursorCodec = () => deps.cursorCodec ?? flagCursorCodec();
  const actorFrom = (c: Parameters<typeof getOrgId>[0]): HistoryActor => {
    const id = getUserId(c);
    return id ? { type: "human", id } : { type: "service", id: "system" };
  };

  routes.post("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<CreateFlagInput>();
    const flag = await service.create(orgId, body, actorFrom(c));
    return created(c, parseWire(flagsRouteTable.create.response, flag, "flag"));
  });

  /**
   * Public storefront metadata for any visitor — every ACTIVE flag with safe
   * fields only (no targeting rules, defaults, or descriptions; those remain
   * behind FLAGS_WRITE below). Values themselves come from /evaluate and SSE.
   * Must be registered before "/:id".
   */
  routes.get("/public", async (c) => {
    const orgId = getOrgId(c);
    const parsed = publicFlagListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "public flags query");
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: PUBLIC_FLAG_LIST_CURSOR_KIND,
      fingerprint: publicFlagListFingerprint(),
      ...LIST_PAGE,
    });
    const page = await service.listPage(
      orgId,
      { status: "active" },
      {
        limit: request.limit,
        position: request.position === null ? null : assertFlagCursorPosition(request.position),
      },
    );
    return ok(
      c,
      parseWire(
        flagsRouteTable.publicList.response,
        {
          items: page.items.map((flag) => ({
            key: flag.key,
            type: flag.type,
            status: flag.status,
            schemaId: flag.schemaId,
            variantId: flag.variantId,
          })),
          nextCursor: page.nextCursor,
        },
        "flags public list",
      ),
    );
  });

  routes.get("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const parsed = flagListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "flags query");
    const filters = flagFiltersFromQuery(parsed.data);
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: FLAG_LIST_CURSOR_KIND,
      fingerprint: flagListFingerprint(filters),
      ...LIST_PAGE,
    });
    const page = await service.listPage(orgId, filters, {
      limit: request.limit,
      position: request.position === null ? null : assertFlagCursorPosition(request.position),
    });
    return ok(c, parseWire(flagsRouteTable.list.response, page, "flags list"));
  });

  routes.get("/count", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const parsed = flagCountQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "flags count query");
    const total = await service.count(orgId, flagFiltersFromQuery(parsed.data));
    return ok(c, parseWire(flagsRouteTable.count.response, { total }, "flags count"));
  });

  routes.get("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flag = await service.get(orgId, c.req.param("id"));
    return ok(c, parseWire(flagsRouteTable.byId.response, flag, "flag"));
  });

  routes.put("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<UpdateFlagInput>();
    const flag = await service.update(orgId, c.req.param("id"), body, actorFrom(c));
    return ok(c, parseWire(flagsRouteTable.update.response, flag, "flag"));
  });

  routes.delete("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flag = await service.archive(orgId, c.req.param("id"), actorFrom(c));
    return ok(c, parseWire(flagsRouteTable.archive.response, flag, "archived flag"));
  });

  routes.get("/:id/evaluations", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flagId = c.req.param("id");
    const parsed = evaluationListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "flag evaluations query");
    const filters: EvaluationFilters = {
      ...(parsed.data.from !== undefined ? { from: parsed.data.from } : {}),
      ...(parsed.data.to !== undefined ? { to: parsed.data.to } : {}),
      ...(parsed.data.subjectKind !== undefined ? { subjectKind: parsed.data.subjectKind } : {}),
    };
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: FLAG_EVALUATIONS_CURSOR_KIND,
      fingerprint: flagEvaluationFingerprint(flagId, filters),
      ...LIST_PAGE,
    });
    const evaluationRecords = await service.listEvaluationsPage(orgId, flagId, filters, {
      limit: request.limit,
      position: request.position === null ? null : assertEvaluationCursorPosition(request.position),
    });
    return ok(
      c,
      parseWire(flagsRouteTable.evaluations.response, evaluationRecords, "flag evaluations"),
    );
  });

  routes.get("/:id/history", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flagId = c.req.param("id");
    const parsed = flagHistoryQuerySchema.safeParse(c.req.query());
    if (!parsed.success) rejectQuery(c, parsed.error.issues, "flag revision history query");
    const filters: FlagRevisionFilters = {
      ...(parsed.data.from ? { from: parsed.data.from } : {}),
      ...(parsed.data.to ? { to: parsed.data.to } : {}),
      ...(parsed.data.actor ? { actor: parsed.data.actor } : {}),
      ...(parsed.data.action ? { action: parsed.data.action as FlagRevisionAction } : {}),
      ...(parsed.data.changedField ? { changedField: parsed.data.changedField } : {}),
    };
    const request = parsePageRequest<CursorPosition>(c, {
      codec: cursorCodec(),
      kind: FLAG_REVISIONS_CURSOR_KIND,
      fingerprint: flagRevisionFingerprint(flagId, filters),
      ...LIST_PAGE,
    });
    const page = await service.listRevisionsPage(orgId, flagId, filters, {
      limit: request.limit,
      position: request.position === null ? null : assertRevisionCursorPosition(request.position),
    });
    return ok(c, parseWire(flagsRouteTable.history.response, page, "flag revision history"));
  });

  routes.get("/:id/lifecycle", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const lifecycle = await service.getLifecycle(getOrgId(c), c.req.param("id"));
    return ok(c, parseWire(flagsRouteTable.lifecycle.response, lifecycle, "flag lifecycle"));
  });

  routes.post("/:id/preview", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const raw: unknown = await c.req.json();
    const parsed = flagPreviewInputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ValidationError(
        "preview",
        parsed.error.issues[0]?.message ?? "invalid flag preview",
      );
    }
    const data = parsed.data;
    const audienceKeys =
      data.subject.kind === "account" && deps.resolvePreviewAudienceKeys
        ? await deps.resolvePreviewAudienceKeys(orgId, data.subject.key)
        : [];
    const preview = await service.preview(orgId, c.req.param("id"), {
      orgId,
      subject: data.subject,
      audienceKeys,
      contextProperties: {
        ...(data.pageKey !== undefined ? { pageKey: data.pageKey } : {}),
        ...(data.locale !== undefined ? { locale: data.locale } : {}),
        ...(data.layoutVariant !== undefined ? { layoutVariant: data.layoutVariant } : {}),
      },
      schemaId: null,
      variantId: null,
    });
    return ok(
      c,
      parseWire(
        flagsRouteTable.preview.response,
        {
          evaluation: preview.result,
          evaluatedRevision: preview.evaluatedRevision,
          status: preview.status,
          wouldServe: preview.wouldServe,
        },
        "flag preview",
      ),
    );
  });

  routes.post("/:id/unarchive", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const flag = await service.unarchive(getOrgId(c), c.req.param("id"), actorFrom(c));
    return ok(c, parseWire(flagsRouteTable.unarchive.response, flag, "unarchived flag"));
  });

  routes.put("/:id/owner", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const raw: unknown = await c.req.json().catch(() => ({}));
    const parsed = resourceOwnerInputSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      throw new ValidationError("owner", parsed.error.issues[0]?.message ?? "invalid flag owner");
    }
    const actor = actorFrom(c);
    const owner =
      parsed.data.owner === undefined
        ? actor.type === "human"
          ? { type: "user" as const, id: actor.id }
          : null
        : parsed.data.owner;
    if (parsed.data.owner === undefined && actor.type !== "human") {
      throw new ValidationError("owner", "owner is required for a non-user actor");
    }
    const lifecycle = await service.changeOwner(getOrgId(c), c.req.param("id"), owner, actor);
    return ok(c, parseWire(flagsRouteTable.owner.response, lifecycle, "flag owner"));
  });
}

/**
 * Validates the flags list response against its descriptor (CON-03).
 *
 * The contract describes the **wire** shape, so this serializes first: the DTO carries `Date`s and the schema declares strings,
 * and parsing before serialization threw. A violation is a server bug, so it surfaces as a coded `StorageError` rather than a
 * raw `ZodError` — the error envelope requires a `code`.
 */
