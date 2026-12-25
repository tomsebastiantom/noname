import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import {
  ADMIN_PANEL_LIST_DEFAULT_LIMIT,
  ADMIN_PANEL_LIST_MAX_LIMIT,
  ADMIN_ROUTE_LIST_DEFAULT_LIMIT,
  ADMIN_ROUTE_LIST_MAX_LIMIT,
  ADMIN_VERSION_LIST_DEFAULT_LIMIT,
  ADMIN_VERSION_LIST_MAX_LIMIT,
  adminManifestSchema,
  adminPanelDraftSchema,
  adminPanelListQuerySchema,
  adminPanelSaveSchema,
  adminRevisionCommandSchema,
  adminRouteDraftSchema,
  adminRouteListQuerySchema,
  adminRouteSaveSchema,
  adminVersionsQuerySchema,
  platformAdminLanguageRouteTable,
  platformAdminLanguageUpdateSchema,
  platformAdminRouteTable,
  userPreferencesRouteTable,
  userPreferencesUpdateSchema,
} from "@noname/contracts";
import { Hono } from "hono";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { parsePageQuery, parsePageRequest } from "../../../kernel/http/pagination";
import { parseWire } from "../../../kernel/http/parsed-response";
import { created, notFound, ok } from "../../../kernel/http/respond";
import { getOrgId } from "../../../platform/org";
import { requireAuthenticatedActor, requirePlatformOperator } from "../../auth/http/middleware";
import type { AdminLanguageService } from "../admin-language";
import type {
  PlatformAdminListCursorPosition,
  PlatformAdminService,
  PlatformAdminVersionCursorPosition,
} from "../ports";
import {
  assertPlatformAdminListCursorPosition,
  assertPlatformAdminVersionCursorPosition,
  PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
  PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
  PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
  platformAdminListFingerprint,
  platformAdminVersionsFingerprint,
} from "../service";

function invalidQuery(
  schemaIssues: readonly { path: PropertyKey[]; message: string }[],
): ValidationError {
  const issue = schemaIssues[0];
  return new ValidationError(
    issue?.path.map(String).join(".") || "query",
    issue?.message ?? "invalid admin query",
  );
}

async function requireAdminManager(c: Parameters<typeof requirePlatformOperator>[0]) {
  const operator = await requirePlatformOperator(c);
  if (operator instanceof Response) return operator;
  if (!operator.permissions.includes(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return operator;
}

/**
 * Platform fallback-language guard: platform operator **and** `platform:admin_language_manage`.
 * The fallback is never self-service and never tenant-grantable; a tenant caller is refused by
 * `requirePlatformOperator` before the permission check.
 */
async function requireAdminLanguageManager(c: Parameters<typeof requirePlatformOperator>[0]) {
  const operator = await requirePlatformOperator(c);
  if (operator instanceof Response) return operator;
  if (!operator.permissions.includes(PERMISSIONS.PLATFORM_ADMIN_LANGUAGE_MANAGE)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return operator;
}

function operatorAudit(operator: { userId: string }): WriteAudit {
  return { actorType: "human", actorId: operator.userId };
}

const panelListPage = {
  defaultLimit: ADMIN_PANEL_LIST_DEFAULT_LIMIT,
  maxLimit: ADMIN_PANEL_LIST_MAX_LIMIT,
};
const routeListPage = {
  defaultLimit: ADMIN_ROUTE_LIST_DEFAULT_LIMIT,
  maxLimit: ADMIN_ROUTE_LIST_MAX_LIMIT,
};
const versionListPage = {
  defaultLimit: ADMIN_VERSION_LIST_DEFAULT_LIMIT,
  maxLimit: ADMIN_VERSION_LIST_MAX_LIMIT,
};

/**
 * Platform-only admin panel/route management API (`/api/platform/admin`).
 *
 * Every handler runs `requirePlatformOperator` (platform org, platform_operator role) and then
 * requires `platform:admin_routes_manage`. A tenant admin therefore receives 403 for reads and
 * writes alike — there is no tenant-grantable alias for that permission and no route fallback.
 */
export interface PlatformAdminRouteOptions {
  /** Admin-UI language service; absent means the language endpoints answer 503 (unconfigured). */
  adminLanguage?: AdminLanguageService;
}

export function createPlatformAdminRoutes(
  service: PlatformAdminService,
  options: PlatformAdminRouteOptions = {},
): Hono {
  const routes = new Hono();

  routes.get("/panels", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const orgId = getOrgId(c);
    const parsed = adminPanelListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, panelListPage);
      }
      throw invalidQuery(parsed.error.issues);
    }
    const filter = {
      status: parsed.data.status ?? null,
      q: parsed.data.q ?? null,
      surface: null,
    };
    const request = parsePageRequest<PlatformAdminListCursorPosition>(c, {
      codec: service.codec(),
      kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
      fingerprint: platformAdminListFingerprint("admin_panel", filter),
      ...panelListPage,
    });
    const position =
      request.position === null ? null : assertPlatformAdminListCursorPosition(request.position);
    const page = await service.listPanels(orgId, filter, { limit: request.limit, position });
    return ok(c, parseWire(platformAdminRouteTable.listPanels.response, page, "admin panels page"));
  });

  routes.post("/panels", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const body = await c.req.json();
    const parsed = adminPanelDraftSchema.safeParse(body);
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const panel = await service.createPanel(getOrgId(c), parsed.data, operatorAudit(operator));
    return created(
      c,
      parseWire(platformAdminRouteTable.createPanel.response, panel, "admin panel"),
    );
  });

  routes.get("/panels/:id/versions", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const orgId = getOrgId(c);
    const parsed = adminVersionsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, versionListPage);
      }
      throw invalidQuery(parsed.error.issues);
    }
    const id = c.req.param("id");
    const request = parsePageRequest<PlatformAdminVersionCursorPosition>(c, {
      codec: service.codec(),
      kind: PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
      fingerprint: platformAdminVersionsFingerprint(orgId, id),
      ...versionListPage,
    });
    const position =
      request.position === null ? null : assertPlatformAdminVersionCursorPosition(request.position);
    const page = await service.listPanelVersions(orgId, id, { limit: request.limit, position });
    return ok(
      c,
      parseWire(platformAdminRouteTable.panelVersions.response, page, "admin panel versions page"),
    );
  });

  routes.get("/panels/:id", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const panel = await service.getPanel(getOrgId(c), c.req.param("id"));
    return panel
      ? ok(c, parseWire(platformAdminRouteTable.getPanel.response, panel, "admin panel"))
      : notFound(c);
  });

  routes.put("/panels/:id", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const body = await c.req.json();
    const parsed = adminPanelSaveSchema.safeParse(body);
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const panel = await service.savePanel({
      orgId: getOrgId(c),
      id: c.req.param("id"),
      input: parsed.data,
      actor: operatorAudit(operator),
    });
    return ok(c, parseWire(platformAdminRouteTable.savePanel.response, panel, "admin panel"));
  });

  routes.post("/panels/:id/publish", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRevisionCommandSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const panel = await service.publishPanel(
      getOrgId(c),
      c.req.param("id"),
      parsed.data.expectedRevision,
      operatorAudit(operator),
    );
    return ok(c, parseWire(platformAdminRouteTable.publishPanel.response, panel, "admin panel"));
  });

  routes.post("/panels/:id/archive", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRevisionCommandSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const panel = await service.archivePanel(
      getOrgId(c),
      c.req.param("id"),
      parsed.data.expectedRevision,
      operatorAudit(operator),
    );
    return ok(c, parseWire(platformAdminRouteTable.archivePanel.response, panel, "admin panel"));
  });

  routes.get("/routes", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const orgId = getOrgId(c);
    const parsed = adminRouteListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, routeListPage);
      }
      throw invalidQuery(parsed.error.issues);
    }
    const filter = {
      status: parsed.data.status ?? null,
      q: parsed.data.q ?? null,
      surface: parsed.data.surface ?? null,
    };
    const request = parsePageRequest<PlatformAdminListCursorPosition>(c, {
      codec: service.codec(),
      kind: PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
      fingerprint: platformAdminListFingerprint("admin_route", filter),
      ...routeListPage,
    });
    const position =
      request.position === null ? null : assertPlatformAdminListCursorPosition(request.position);
    const page = await service.listRoutes(orgId, filter, { limit: request.limit, position });
    return ok(c, parseWire(platformAdminRouteTable.listRoutes.response, page, "admin routes page"));
  });

  routes.post("/routes", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRouteDraftSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const route = await service.createRoute(getOrgId(c), parsed.data, operatorAudit(operator));
    return created(
      c,
      parseWire(platformAdminRouteTable.createRoute.response, route, "admin route"),
    );
  });

  routes.get("/routes/:id/versions", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const orgId = getOrgId(c);
    const parsed = adminVersionsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      if (
        parsed.error.issues.some((issue) => issue.path[0] === "limit" || issue.path[0] === "cursor")
      ) {
        parsePageQuery(c, versionListPage);
      }
      throw invalidQuery(parsed.error.issues);
    }
    const id = c.req.param("id");
    const request = parsePageRequest<PlatformAdminVersionCursorPosition>(c, {
      codec: service.codec(),
      kind: PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
      fingerprint: platformAdminVersionsFingerprint(orgId, id),
      ...versionListPage,
    });
    const position =
      request.position === null ? null : assertPlatformAdminVersionCursorPosition(request.position);
    const page = await service.listRouteVersions(orgId, id, { limit: request.limit, position });
    return ok(
      c,
      parseWire(platformAdminRouteTable.routeVersions.response, page, "admin route versions page"),
    );
  });

  routes.get("/routes/:id", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const route = await service.getRoute(getOrgId(c), c.req.param("id"));
    return route
      ? ok(c, parseWire(platformAdminRouteTable.getRoute.response, route, "admin route"))
      : notFound(c);
  });

  routes.put("/routes/:id", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRouteSaveSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const route = await service.saveRoute({
      orgId: getOrgId(c),
      id: c.req.param("id"),
      input: parsed.data,
      actor: operatorAudit(operator),
    });
    return ok(c, parseWire(platformAdminRouteTable.saveRoute.response, route, "admin route"));
  });

  routes.post("/routes/:id/publish", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRevisionCommandSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const route = await service.publishRoute(
      getOrgId(c),
      c.req.param("id"),
      parsed.data.expectedRevision,
      operatorAudit(operator),
    );
    return ok(c, parseWire(platformAdminRouteTable.publishRoute.response, route, "admin route"));
  });

  routes.post("/routes/:id/archive", async (c) => {
    const operator = await requireAdminManager(c);
    if (operator instanceof Response) return operator;
    const parsed = adminRevisionCommandSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const route = await service.archiveRoute(
      getOrgId(c),
      c.req.param("id"),
      parsed.data.expectedRevision,
      operatorAudit(operator),
    );
    return ok(c, parseWire(platformAdminRouteTable.archiveRoute.response, route, "admin route"));
  });

  // Platform-wide admin-UI fallback language (`/api/platform/admin/admin-language-fallback`).
  // Platform-only write:
  // it changes admin labels on both surfaces and never site content or a tenant's languages.
  routes.get("/admin-language-fallback", async (c) => {
    const operator = await requireAdminLanguageManager(c);
    if (operator instanceof Response) return operator;
    if (!options.adminLanguage) return c.json({ error: "Admin language is not configured" }, 503);
    const state = await options.adminLanguage.getPlatformState();
    return ok(
      c,
      parseWire(platformAdminLanguageRouteTable.read.response, state, "platform admin language"),
    );
  });

  routes.put("/admin-language-fallback", async (c) => {
    const operator = await requireAdminLanguageManager(c);
    if (operator instanceof Response) return operator;
    if (!options.adminLanguage) return c.json({ error: "Admin language is not configured" }, 503);
    const parsed = platformAdminLanguageUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const state = await options.adminLanguage.setPlatformFallback(
      parsed.data.fallbackLocale,
      operatorAudit(operator),
    );
    return ok(
      c,
      parseWire(platformAdminLanguageRouteTable.update.response, state, "platform admin language"),
    );
  });

  return routes;
}

export interface AdminManifestRouteOptions {
  /** Read the configured platform org at request time. Defaults to `PLATFORM_ORG_ID`. */
  platformOrgId?: () => string | null | undefined;
}

/**
 * Signed-in caller manifest (`/api/admin/manifest`, mounted under `/api/admin`).
 *
 * Surface eligibility is applied first: a tenant org can only ever receive `tenant`/`both`
 * records, never `platform` metadata, even if it presented a platform-only permission string.
 * Permissions then filter by declared requirements. Only published route rows and their
 * published panels are read from the platform org; a route whose panel is unavailable is dropped.
 */
export function createAdminManifestRoutes(
  service: PlatformAdminService,
  options: AdminManifestRouteOptions = {},
): Hono {
  const routes = new Hono();
  const platformOrgId =
    options.platformOrgId ??
    (() => (typeof process !== "undefined" ? process.env.PLATFORM_ORG_ID?.trim() || null : null));

  routes.get("/manifest", async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
    const callerOrgId = getOrgId(c);
    if (!callerOrgId) return c.json({ error: "org required" }, 400);
    const platform = platformOrgId()?.trim();
    if (!platform) {
      return c.json({ error: "Platform admin registry is not configured" }, 503);
    }
    const manifest = await service.manifest({
      platformOrgId: platform,
      callerOrgId,
      permissions: [...actor.permissions, ...(actor.verticalPermissions ?? [])],
      userId: actor.userId,
    });
    return ok(c, parseWire(adminManifestSchema, manifest, "admin manifest"));
  });

  return routes;
}

export interface UserPreferencesRouteOptions {
  /** Admin-UI language service supplying the display-language preference + resolution context. */
  adminLanguage?: AdminLanguageService;
}

/**
 * The signed-in caller's account preferences (`GET/PATCH /api/me/preferences`), mounted under
 * `/api/me` and shared by both admin surfaces.
 *
 * Self-only: the target is the verified actor, never a path/query/body user id. The update body is
 * strict, so an IDOR-shaped field is rejected; no tenant or admin permission is required. The
 * stored value is account-level; `displayLanguage` is derived read-only context for the card.
 */
export function createUserPreferencesRoutes(options: UserPreferencesRouteOptions = {}): Hono {
  const routes = new Hono();

  routes.get("/preferences", async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
    if (!options.adminLanguage) {
      return c.json({ error: "User preferences are not configured" }, 503);
    }
    const state = await options.adminLanguage.getSelfState(actor.userId);
    return ok(c, parseWire(userPreferencesRouteTable.read.response, state, "user preferences"));
  });

  routes.patch("/preferences", async (c) => {
    const actor = await requireAuthenticatedActor(c);
    if (actor instanceof Response) return actor;
    if (actor.type !== "human") return c.json({ error: "Forbidden" }, 403);
    if (!options.adminLanguage) {
      return c.json({ error: "User preferences are not configured" }, 503);
    }
    const parsed = userPreferencesUpdateSchema.safeParse(await c.req.json());
    if (!parsed.success) throw invalidQuery(parsed.error.issues);
    const state = await options.adminLanguage.setUserPreference(
      actor.userId,
      parsed.data.displayLocale ?? null,
    );
    return ok(c, parseWire(userPreferencesRouteTable.update.response, state, "user preferences"));
  });

  return routes;
}
