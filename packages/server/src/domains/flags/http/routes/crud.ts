import { PERMISSIONS } from "@noname/auth";
import {
  evaluationListQuerySchema,
  flagCountQuerySchema,
  flagListQuerySchema,
  flagsRouteTable,
  publicFlagListQuerySchema,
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
import { getOrgId } from "../../../../platform/org";
import { denyUnless } from "../../../auth/http/middleware";
import {
  assertEvaluationCursorPosition,
  assertFlagCursorPosition,
  FLAG_EVALUATIONS_CURSOR_KIND,
  FLAG_LIST_CURSOR_KIND,
  flagCursorCodec,
  flagEvaluationFingerprint,
  flagListFingerprint,
  PUBLIC_FLAG_LIST_CURSOR_KIND,
  publicFlagListFingerprint,
} from "../../pagination";
import type {
  CreateFlagInput,
  EvaluationFilters,
  FlagFilters,
  FlagStatus,
  FlagType,
  UpdateFlagInput,
} from "../../ports";
import type { FlagRouteDeps } from "./deps";

const LIST_PAGE = { defaultLimit: 50, maxLimit: 200 } as const;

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

  routes.post("/", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const body = await c.req.json<CreateFlagInput>();
    const flag = await service.create(orgId, body);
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
    const flag = await service.update(orgId, c.req.param("id"), body);
    return ok(c, parseWire(flagsRouteTable.update.response, flag, "flag"));
  });

  routes.delete("/:id", async (c) => {
    const denied = await denyUnless(c, PERMISSIONS.FLAGS_WRITE);
    if (denied) return denied;
    const orgId = getOrgId(c);
    const flag = await service.archive(orgId, c.req.param("id"));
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
}

/**
 * Validates the flags list response against its descriptor (CON-03).
 *
 * The contract describes the **wire** shape, so this serializes first: the DTO carries `Date`s and the schema declares strings,
 * and parsing before serialization threw. A violation is a server bug, so it surfaces as a coded `StorageError` rather than a
 * raw `ZodError` — the error envelope requires a `code`.
 */
