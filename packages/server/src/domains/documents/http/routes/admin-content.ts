import { PERMISSIONS } from "@noname/auth";
import {
  adminContentRouteTable,
  CONTENT_ADMIN_DEFAULT_LIMIT,
  CONTENT_ADMIN_MAX_LIMIT,
  contentAdminEntriesQuerySchema,
} from "@noname/contracts";
import { Hono } from "hono";
import type {
  ContentAdminCursorPosition,
  ContentAdminSearchStore,
} from "../../../../kernel/documents/ports";
import { DomainError, ValidationError } from "../../../../kernel/errors/domain-error";
import type { CursorCodec } from "../../../../kernel/http/pagination";
import { parsePageQuery, parsePageRequest } from "../../../../kernel/http/pagination";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { ok } from "../../../../kernel/http/respond";
import { getOrgId } from "../../../../platform/org";
import { requireActorPermission } from "../../../auth/http/middleware";
import {
  assertContentAdminCursorPosition,
  CONTENT_ADMIN_ENTRIES_CURSOR_KIND,
  type ContentAdminEntriesFilter,
  contentAdminEntriesFingerprint,
  createContentAdminEntriesService,
} from "../../services/content-admin-entries.service";

export interface AdminContentRoutesOptions {
  /** Absent in compositions that never mounted a Postgres store: the route answers 503, not a fake list. */
  store?: ContentAdminSearchStore;
  /** Test/deployment injection; production resolves the shared env-configured codec lazily. */
  cursorCodec?: CursorCodec;
}

/**
 * The admin Content entries list, mounted at `/api/admin/content` (so the route is
 * `GET /api/admin/content/entries`).
 *
 * Every request authenticates first (`content:draft_write`) and reads the org from the request
 * context; neither org scope nor permission is ever taken from the cursor. Cursors are bound to the
 * normalised q/type/status/folder/sort/direction; changing any of them is a named 400.
 */
export function createAdminContentRoutes(options: AdminContentRoutesOptions): Hono {
  const routes = new Hono();
  const service = options.store
    ? createContentAdminEntriesService(options.store, { cursorCodec: options.cursorCodec })
    : null;

  routes.get("/entries", async (c) => {
    const actor = await requireActorPermission(c, PERMISSIONS.CONTENT_DRAFT_WRITE);
    if (actor instanceof Response) return actor;
    if (!service) {
      return c.json(
        { error: "Content entries search is unavailable", code: "SERVICE_UNAVAILABLE" },
        503,
      );
    }
    try {
      const orgId = getOrgId(c);
      // Hono's `query()` keeps one value per key; the contract also accepts repeated `type`.
      const raw: Record<string, unknown> = { ...c.req.query() };
      const repeatedTypes = c.req.queries("type");
      if (repeatedTypes !== undefined) raw.type = repeatedTypes;
      const parsed = contentAdminEntriesQuerySchema.safeParse(raw);
      if (!parsed.success) {
        if (
          parsed.error.issues.some(
            (issue) => issue.path[0] === "limit" || issue.path[0] === "cursor",
          )
        ) {
          // Re-run through the shared parser so the wire gets the named
          // INVALID_PAGE_LIMIT / INVALID_CURSOR 400 rather than a generic validation error.
          parsePageQuery(c, {
            defaultLimit: CONTENT_ADMIN_DEFAULT_LIMIT,
            maxLimit: CONTENT_ADMIN_MAX_LIMIT,
          });
        }
        const issue = parsed.error.issues[0];
        throw new ValidationError(
          issue?.path.join(".") || "query",
          issue?.message ?? "invalid content entries query",
        );
      }
      const data = parsed.data;
      const filter: ContentAdminEntriesFilter = {
        q: data.q,
        types: data.types,
        status: data.status,
        folderId: data.folder,
        locale: data.locale,
        sort: data.sort,
        direction: data.direction,
      };
      const request = parsePageRequest<ContentAdminCursorPosition>(c, {
        codec: service.codec(),
        kind: CONTENT_ADMIN_ENTRIES_CURSOR_KIND,
        fingerprint: contentAdminEntriesFingerprint(filter),
        defaultLimit: CONTENT_ADMIN_DEFAULT_LIMIT,
        maxLimit: CONTENT_ADMIN_MAX_LIMIT,
      });
      const position =
        request.position === null
          ? null
          : assertContentAdminCursorPosition(filter.sort, request.position);
      const page = await service.list(orgId, filter, { limit: request.limit, position });
      return ok(
        c,
        parseWire(adminContentRouteTable.entries.response, page, "content entries page"),
      );
    } catch (cause) {
      if (cause instanceof DomainError) {
        return c.json(
          { error: cause.message, code: cause.code, details: cause.details },
          cause.httpStatus,
        );
      }
      throw cause;
    }
  });

  return routes;
}
