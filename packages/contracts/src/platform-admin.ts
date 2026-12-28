import { z } from "zod";
import { adminManifestLanguageSchema, adminManifestShellSchema } from "./admin-language";
import { adminManifestNavigationSchema } from "./navigation";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/**
 * Platform-owned admin panels and routes (RFC — Platform-owned admin panels and routes, 2026-12-17).
 *
 * These are reserved, platform-scoped `documents` types (`admin_panel`, `admin_route`), not tenant
 * `layout`/`route` records. A route declares a permission requirement; it never grants one. The
 * server computes the signed-in caller's manifest from the published records, the caller's org
 * type and their effective permissions (`GET /api/admin/manifest`).
 */
export const ADMIN_PANEL_DOCUMENT_TYPE = "admin_panel";
export const ADMIN_ROUTE_DOCUMENT_TYPE = "admin_route";

export const ADMIN_PANEL_RENDER_MODES = ["spec", "capability"] as const;
export const adminPanelRenderModeSchema = z.enum(ADMIN_PANEL_RENDER_MODES);

export const ADMIN_ROUTE_SURFACES = ["platform", "tenant", "both"] as const;
export const adminRouteSurfaceSchema = z.enum(ADMIN_ROUTE_SURFACES);
export type AdminRouteSurface = z.infer<typeof adminRouteSurfaceSchema>;

/** Permission keys accepted in a route definition: kernel `verb:name` or a registered vertical key. */
export const adminPermissionKeySchema = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/, "permission must be a namespaced permission key");

/** A panel's human label. The renderer owns the presentation; this is configuration data. */
export const adminTitleSchema = z.string().trim().min(1).max(200);
export const adminDescriptionSchema = z.string().trim().max(4000);
export const adminSectionSchema = z.string().trim().min(1).max(64);
export const adminOrderSchema = z.number().int().min(0).max(100_000);
export const adminIconSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/, "icon must be a lowercase icon name");

/**
 * A json-render panel spec: the renderer's registered components/actions only.
 *
 * The shallow shape is deliberate and mirrors `layoutSpecSchema`. Element payloads are validated
 * against the component catalogue at the service boundary (`validateLayoutSpec`), never evaluated.
 * `root` is an element id and `elements` is an element map — no functions, paths or executable code
 * exist in this model.
 */
export const adminPanelSpecSchema = z.strictObject({
  root: z.string().min(1).max(200),
  elements: z.record(z.string().max(200), z.unknown()),
  /** Optional initial state for the renderer's state model; still pure JSON data. */
  state: z.record(z.string().max(200), z.unknown()).optional(),
});

/** Stored/normalized panel data. */
export const adminPanelDataSchema = z
  .strictObject({
    title: adminTitleSchema,
    description: adminDescriptionSchema.nullable(),
    renderMode: adminPanelRenderModeSchema,
    spec: adminPanelSpecSchema.optional(),
    panelKey: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
    contentRefs: z.array(z.string().uuid()).max(50),
  })
  .superRefine((value, ctx) => {
    if (value.renderMode === "spec") {
      if (value.spec === undefined) {
        ctx.addIssue({ code: "custom", path: ["spec"], message: "spec is required" });
      }
      if (value.panelKey !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["panelKey"],
          message: "panelKey is only valid when renderMode is 'capability'",
        });
      }
    } else {
      if (value.panelKey === undefined) {
        ctx.addIssue({ code: "custom", path: ["panelKey"], message: "panelKey is required" });
      }
      if (value.spec !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["spec"],
          message: "spec is only valid when renderMode is 'spec'",
        });
      }
    }
    if (new Set(value.contentRefs).size !== value.contentRefs.length) {
      ctx.addIssue({
        code: "custom",
        path: ["contentRefs"],
        message: "contentRefs must be unique",
      });
    }
  });
export type AdminPanelData = z.infer<typeof adminPanelDataSchema>;

/** `POST /api/platform/admin/panels` body. Omitted optional fields normalize in the service. */
export const adminPanelDraftSchema = z
  .strictObject({
    title: adminTitleSchema,
    description: adminDescriptionSchema.nullable().optional(),
    renderMode: adminPanelRenderModeSchema,
    spec: adminPanelSpecSchema.optional(),
    panelKey: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
    contentRefs: z.array(z.string().uuid()).max(50).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.renderMode === "spec") {
      if (value.spec === undefined) {
        ctx.addIssue({ code: "custom", path: ["spec"], message: "spec is required" });
      }
      if (value.panelKey !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["panelKey"],
          message: "panelKey is only valid when renderMode is 'capability'",
        });
      }
    } else {
      if (value.panelKey === undefined) {
        ctx.addIssue({ code: "custom", path: ["panelKey"], message: "panelKey is required" });
      }
      if (value.spec !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["spec"],
          message: "spec is only valid when renderMode is 'spec'",
        });
      }
    }
    const refs = value.contentRefs ?? [];
    if (new Set(refs).size !== refs.length) {
      ctx.addIssue({
        code: "custom",
        path: ["contentRefs"],
        message: "contentRefs must be unique",
      });
    }
  });
export type AdminPanelDraft = z.infer<typeof adminPanelDraftSchema>;

/** `PUT /api/platform/admin/panels/:id` body — a full draft save with the revision it replaces. */
export const adminPanelSaveSchema = z
  .strictObject({
    title: adminTitleSchema,
    description: adminDescriptionSchema.nullable().optional(),
    renderMode: adminPanelRenderModeSchema,
    spec: adminPanelSpecSchema.optional(),
    panelKey: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
    contentRefs: z.array(z.string().uuid()).max(50).optional(),
    expectedRevision: z.number().int().positive(),
  })
  .superRefine((value, ctx) => {
    if (value.renderMode === "spec") {
      if (value.spec === undefined) {
        ctx.addIssue({ code: "custom", path: ["spec"], message: "spec is required" });
      }
      if (value.panelKey !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["panelKey"],
          message: "panelKey is only valid when renderMode is 'capability'",
        });
      }
    } else {
      if (value.panelKey === undefined) {
        ctx.addIssue({ code: "custom", path: ["panelKey"], message: "panelKey is required" });
      }
      if (value.spec !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["spec"],
          message: "spec is only valid when renderMode is 'spec'",
        });
      }
    }
    const refs = value.contentRefs ?? [];
    if (new Set(refs).size !== refs.length) {
      ctx.addIssue({
        code: "custom",
        path: ["contentRefs"],
        message: "contentRefs must be unique",
      });
    }
  });
export type AdminPanelSaveInput = z.infer<typeof adminPanelSaveSchema>;

/**
 * Admin route path grammar (validated, never evaluated).
 *
 * - starts with `/admin`; `/admin` itself is the only bare path, otherwise `/admin/...`;
 * - lowercase static segments (`a-z0-9._-`, starting alphanumeric) or a typed `:param`;
 * - no query, fragment, whitespace, backslash, percent-escape or dot segment;
 * - no empty/trailing segments, at most 12 segments and 8 parameters, 512 characters.
 *
 * Percent escapes are refused outright rather than decoded: encoded separators/dots are a
 * classic path-confusion input and admin routes have no need for them.
 */
export function isValidAdminRoutePath(path: string): boolean {
  if (path.length < 6 || path.length > 512) return false;
  if (path === "/admin") return true;
  if (!path.startsWith("/admin/") || path.endsWith("/")) return false;
  if (/[?#\s\\%]/.test(path)) return false;
  const rest = path.slice("/admin/".length);
  if (!rest) return false;
  const segments = rest.split("/");
  if (segments.length > 12) return false;
  const params = new Set<string>();
  for (const segment of segments) {
    if (/^:[A-Za-z][A-Za-z0-9_]*$/.test(segment)) {
      const name = segment.slice(1);
      if (params.has(name)) return false;
      params.add(name);
      continue;
    }
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(segment)) return false;
    if (segment === "." || segment === "..") return false;
  }
  return params.size <= 8;
}

export const adminRoutePathSchema = z.string().trim().max(512).refine(isValidAdminRoutePath, {
  message:
    "path must be a canonical /admin path with lowercase static segments or :param segments, and no query, fragment, traversal or encoding",
});

/**
 * Whether two valid admin route patterns can match the same concrete path.
 *
 * Route matching is exact-segment: static segments match only themselves, a `:param` matches any
 * single segment. Two patterns overlap when they have the same segment count and every position is
 * compatible (both static and equal, or at least one is a parameter). Parameter names are not part
 * of identity: `/admin/workflows/:workflowId` and `/admin/workflows/:id` overlap, as do
 * `/admin/workflows/new` and `/admin/workflows/:workflowId`. Callers pair this with surface overlap;
 * they reject overlaps rather than relying on declaration order.
 */
export function adminRoutePathsOverlap(left: string, right: string): boolean {
  const segments = (path: string): string[] =>
    path === "/admin" ? [] : path.slice("/admin/".length).split("/");
  const leftSegments = segments(left);
  const rightSegments = segments(right);
  if (leftSegments.length !== rightSegments.length) return false;
  return leftSegments.every((segment, index) => {
    const other = rightSegments[index];
    if (segment.startsWith(":") || other?.startsWith(":")) return true;
    return segment === other;
  });
}

const adminRoutePermissionListSchema = z
  .array(adminPermissionKeySchema)
  .max(32)
  .refine((value) => new Set(value).size === value.length, "requiredPermissions must be unique");

/** Stored/normalized admin route data. */
export const adminRouteDataSchema = z.strictObject({
  path: adminRoutePathSchema,
  panelRef: z.string().uuid(),
  title: adminTitleSchema,
  section: adminSectionSchema,
  order: adminOrderSchema,
  icon: adminIconSchema.nullable(),
  surface: adminRouteSurfaceSchema,
  requiredPermissions: adminRoutePermissionListSchema,
  /**
   * Disjunctive requirement: when present/non-empty the caller must hold at least one of these in
   * addition to satisfying `requiredPermissions`. `requiredPermissions: []` alone means "no
   * requirement", so an OR rule (e.g. any staff permission for the dashboard) needs its own field.
   */
  requiredAnyPermissions: adminRoutePermissionListSchema.optional(),
  /**
   * `false` keeps a route resolvable by direct URL but out of the generated sidebar. Detail and
   * alias routes (workflow editor, agent review/policy, settings aliases) use it so the manifest
   * remains the single source of both route resolution and navigation membership.
   */
  nav: z.boolean().optional(),
  /**
   * `true` places the route in the signed-in profile menu instead of the sidebar. Account routes use
   * it so My account has one destination without a duplicate sidebar group; the route stays
   * resolvable in the manifest. Unlike `nav`, this is presentation and may move for system routes.
   */
  profileMenu: z.boolean().optional(),
  system: z.boolean(),
  /**
   * Extension that must be installed in the caller's org for this route to be visible. The server
   * manifest is authoritative: a tenant holding a stale permission but without the extension never
   * receives the route or its panel.
   */
  requiredExtension: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .optional(),
});
export type AdminRouteData = z.infer<typeof adminRouteDataSchema>;

/** `POST /api/platform/admin/routes` body. */
export const adminRouteDraftSchema = z.strictObject({
  path: adminRoutePathSchema,
  panelRef: z.string().uuid(),
  title: adminTitleSchema,
  section: adminSectionSchema,
  order: adminOrderSchema,
  icon: adminIconSchema.nullable().optional(),
  surface: adminRouteSurfaceSchema,
  requiredPermissions: adminRoutePermissionListSchema,
  requiredAnyPermissions: adminRoutePermissionListSchema.optional(),
  nav: z.boolean().optional(),
  profileMenu: z.boolean().optional(),
  requiredExtension: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .optional(),
});
export type AdminRouteDraft = z.infer<typeof adminRouteDraftSchema>;

/** `PUT /api/platform/admin/routes/:id` body — a full draft save with the revision it replaces. */
export const adminRouteSaveSchema = z.strictObject({
  path: adminRoutePathSchema,
  panelRef: z.string().uuid(),
  title: adminTitleSchema,
  section: adminSectionSchema,
  order: adminOrderSchema,
  icon: adminIconSchema.nullable().optional(),
  surface: adminRouteSurfaceSchema,
  requiredPermissions: adminRoutePermissionListSchema,
  requiredAnyPermissions: adminRoutePermissionListSchema.optional(),
  nav: z.boolean().optional(),
  profileMenu: z.boolean().optional(),
  requiredExtension: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,63}$/)
    .optional(),
  expectedRevision: z.number().int().positive(),
});
export type AdminRouteSaveInput = z.infer<typeof adminRouteSaveSchema>;

/** Body for publish/archive commands. Every lifecycle mutation cites the revision it reviewed. */
export const adminRevisionCommandSchema = z.strictObject({
  expectedRevision: z.number().int().positive(),
});
export type AdminRevisionCommand = z.infer<typeof adminRevisionCommandSchema>;

const adminDocumentBase = {
  id: z.string().uuid(),
  orgId: z.string().min(1),
  status: z.enum(["draft", "published", "archived"]),
  /** Optimistic revision of the whole definition; every save, publish or archive bumps it by one. */
  revision: z.number().int().positive(),
  /** Revision of the latest immutable publication snapshot; null when never published. */
  publishedRevision: z.number().int().positive().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
};

export const adminPanelDtoSchema = z.strictObject({
  ...adminDocumentBase,
  type: z.literal(ADMIN_PANEL_DOCUMENT_TYPE),
  data: adminPanelDataSchema,
});
export type AdminPanelDto = z.infer<typeof adminPanelDtoSchema>;

export const adminRouteDtoSchema = z.strictObject({
  ...adminDocumentBase,
  type: z.literal(ADMIN_ROUTE_DOCUMENT_TYPE),
  data: adminRouteDataSchema,
});
export type AdminRouteDto = z.infer<typeof adminRouteDtoSchema>;

export type AdminDocumentDto = AdminPanelDto | AdminRouteDto;

export const ADMIN_PANEL_LIST_DEFAULT_LIMIT = 50;
export const ADMIN_PANEL_LIST_MAX_LIMIT = 200;
export const ADMIN_ROUTE_LIST_DEFAULT_LIMIT = 50;
export const ADMIN_ROUTE_LIST_MAX_LIMIT = 200;
export const ADMIN_VERSION_LIST_DEFAULT_LIMIT = 50;
export const ADMIN_VERSION_LIST_MAX_LIMIT = 200;

const adminListFilterFields = {
  status: z.enum(["draft", "published", "archived"]).optional(),
  q: z
    .preprocess(
      (value) => (typeof value === "string" ? value.trim() || undefined : value),
      z.string().max(200).optional(),
    )
    .optional(),
};

export const adminPanelListQuerySchema = z.strictObject({
  ...pageQueryFields({
    defaultLimit: ADMIN_PANEL_LIST_DEFAULT_LIMIT,
    maxLimit: ADMIN_PANEL_LIST_MAX_LIMIT,
  }),
  ...adminListFilterFields,
});
export type AdminPanelListQuery = z.infer<typeof adminPanelListQuerySchema>;

export const adminRouteListQuerySchema = z.strictObject({
  ...pageQueryFields({
    defaultLimit: ADMIN_ROUTE_LIST_DEFAULT_LIMIT,
    maxLimit: ADMIN_ROUTE_LIST_MAX_LIMIT,
  }),
  ...adminListFilterFields,
  surface: adminRouteSurfaceSchema.optional(),
});
export type AdminRouteListQuery = z.infer<typeof adminRouteListQuerySchema>;

export const adminPanelPageDtoSchema = cursorPageSchema(adminPanelDtoSchema);
export type AdminPanelPageDto = z.infer<typeof adminPanelPageDtoSchema>;
export const adminRoutePageDtoSchema = cursorPageSchema(adminRouteDtoSchema);
export type AdminRoutePageDto = z.infer<typeof adminRoutePageDtoSchema>;

export const adminVersionsQuerySchema = z.strictObject(
  pageQueryFields({
    defaultLimit: ADMIN_VERSION_LIST_DEFAULT_LIMIT,
    maxLimit: ADMIN_VERSION_LIST_MAX_LIMIT,
  }),
);

/** One immutable publication snapshot of an admin definition. `revision` is the revision that went live. */
export const adminDocumentVersionDtoSchema = z.strictObject({
  id: z.string().uuid(),
  documentId: z.string().uuid(),
  type: z.enum([ADMIN_PANEL_DOCUMENT_TYPE, ADMIN_ROUTE_DOCUMENT_TYPE]),
  revision: z.number().int().positive(),
  data: z.record(z.string(), z.unknown()),
  publishedAt: z.string(),
  publishedBy: z.string().nullable(),
});
export type AdminDocumentVersionDto = z.infer<typeof adminDocumentVersionDtoSchema>;

export const adminDocumentVersionPageDtoSchema = cursorPageSchema(adminDocumentVersionDtoSchema);
export type AdminDocumentVersionPageDto = z.infer<typeof adminDocumentVersionPageDtoSchema>;

/** A manifest route + panel pair after server-side surface and effective-permission filtering. */
export const adminManifestRouteSchema = z.strictObject({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  ...adminRouteDataSchema.shape,
});
export type AdminManifestRoute = z.infer<typeof adminManifestRouteSchema>;

export const adminManifestPanelSchema = z.strictObject({
  id: z.string().uuid(),
  revision: z.number().int().positive(),
  ...adminPanelDataSchema.shape,
});
export type AdminManifestPanel = z.infer<typeof adminManifestPanelSchema>;

/**
 * The caller's admin manifest.
 *
 * `orgType` is the caller's org class; `routes`/`panels` contain only published records the caller
 * may see. A tenant caller never receives a `platform`-surface route, even if a permission claim
 * were forged or misconfigured — the server filters the surface before permissions.
 */
export const adminManifestSchema = z.strictObject({
  generatedAt: z.string(),
  orgType: z.enum(["platform", "tenant"]),
  /**
   * The caller's effective permission set from the verified request context. The manifest already
   * filtered routes/panels; this lets code-owned components hide write affordances that are
   * hardcoded inside the component rather than declared as spec action props (the old operator
   * `/session` projection does not carry platform grants). Optional for older servers/fixtures.
   */
  permissions: z.array(adminPermissionKeySchema).optional(),
  /**
   * The resolved admin-UI language for this caller (preference → platform fallback → base).
   * Optional for older servers/fixtures; when present, `shell` carries the base shell labels with
   * the effective pack's overrides applied, and route `title`/`section` and panel flat props are
   * already localized server-side.
   */
  effectiveAdminLocale: z.string().min(2).max(64).optional(),
  adminLanguage: adminManifestLanguageSchema.optional(),
  shell: adminManifestShellSchema.optional(),
  /**
   * Shared navigation menus projected for this caller (RFC — Admin navigation menus as content,
   * 2026-12-28). Optional until the manifest cutover makes every producer emit it.
   */
  navigation: adminManifestNavigationSchema.optional(),
  routes: z.array(adminManifestRouteSchema),
  panels: z.array(adminManifestPanelSchema),
});
export type AdminManifest = z.infer<typeof adminManifestSchema>;

export const ADMIN_MANIFEST_PATH = "/api/admin/manifest";
export const PLATFORM_ADMIN_PANELS_PATH = "/api/platform/admin/panels";
export const PLATFORM_ADMIN_ROUTES_PATH = "/api/platform/admin/routes";

/**
 * Every platform-admin management route and the caller manifest, as wire descriptors.
 * Paths are absolute because the platform management API and the signed-in manifest are separate mounts.
 */
export const platformAdminRouteTable = {
  listPanels: {
    method: "GET",
    path: PLATFORM_ADMIN_PANELS_PATH,
    query: adminPanelListQuerySchema,
    response: adminPanelPageDtoSchema,
  },
  getPanel: {
    method: "GET",
    path: `${PLATFORM_ADMIN_PANELS_PATH}/:id`,
    response: adminPanelDtoSchema,
  },
  createPanel: {
    method: "POST",
    path: PLATFORM_ADMIN_PANELS_PATH,
    response: adminPanelDtoSchema,
  },
  savePanel: {
    method: "PUT",
    path: `${PLATFORM_ADMIN_PANELS_PATH}/:id`,
    response: adminPanelDtoSchema,
  },
  publishPanel: {
    method: "POST",
    path: `${PLATFORM_ADMIN_PANELS_PATH}/:id/publish`,
    response: adminPanelDtoSchema,
  },
  archivePanel: {
    method: "POST",
    path: `${PLATFORM_ADMIN_PANELS_PATH}/:id/archive`,
    response: adminPanelDtoSchema,
  },
  panelVersions: {
    method: "GET",
    path: `${PLATFORM_ADMIN_PANELS_PATH}/:id/versions`,
    query: adminVersionsQuerySchema,
    response: adminDocumentVersionPageDtoSchema,
  },
  listRoutes: {
    method: "GET",
    path: PLATFORM_ADMIN_ROUTES_PATH,
    query: adminRouteListQuerySchema,
    response: adminRoutePageDtoSchema,
  },
  getRoute: {
    method: "GET",
    path: `${PLATFORM_ADMIN_ROUTES_PATH}/:id`,
    response: adminRouteDtoSchema,
  },
  createRoute: {
    method: "POST",
    path: PLATFORM_ADMIN_ROUTES_PATH,
    response: adminRouteDtoSchema,
  },
  saveRoute: {
    method: "PUT",
    path: `${PLATFORM_ADMIN_ROUTES_PATH}/:id`,
    response: adminRouteDtoSchema,
  },
  publishRoute: {
    method: "POST",
    path: `${PLATFORM_ADMIN_ROUTES_PATH}/:id/publish`,
    response: adminRouteDtoSchema,
  },
  archiveRoute: {
    method: "POST",
    path: `${PLATFORM_ADMIN_ROUTES_PATH}/:id/archive`,
    response: adminRouteDtoSchema,
  },
  routeVersions: {
    method: "GET",
    path: `${PLATFORM_ADMIN_ROUTES_PATH}/:id/versions`,
    query: adminVersionsQuerySchema,
    response: adminDocumentVersionPageDtoSchema,
  },
  manifest: {
    method: "GET",
    path: ADMIN_MANIFEST_PATH,
    response: adminManifestSchema,
  },
} as const satisfies Record<
  string,
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;
