import { z } from "zod";
import { agentPoliciesSchema } from "./agent";
import { layoutRenderAsSchema } from "./edge";

/**
 * Documents and their assets (CON-01).
 *
 * Covers the whole documents surface: assets, content-types, content entries, layouts, pages, refs, snapshots, document ops, tenant
 * settings and the public storefront content page.
 *
 * An asset is a document of type `asset` — the shared row shape is declared once here and extended, which is why the asset schema is
 * an extension rather than a copy of fifteen fields.
 */
export const documentEnvironmentDtoSchema = z.enum(["live", "preview"]);
export const documentStatusDtoSchema = z.enum(["draft", "published", "archived"]);

/** The row every document type shares. */
const documentRowSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  key: z.string(),
  version: z.number().int().nonnegative(),
  /**
   * Which shape of `data` this row was written against (DOC-01). Separate from `version`: that one is optimistic concurrency and says nothing
   * about the shape, so a reader that must interpret an older document branches on this.
   */
  schemaVersion: z.number().int().positive(),
  segment: z.string(),
  environment: documentEnvironmentDtoSchema,
  /** The preview changeset this row was published into; null for live rows and drafts. */
  snapshotId: z.string().nullable(),
  status: documentStatusDtoSchema,
  baseVersion: z.number().int().nullable(),
  data: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()),
  collectionId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

/** The platform's closed document vocabulary, mirroring `DocumentType`. */
export const documentTypeDtoSchema = z.enum([
  "content",
  "content_type",
  "page",
  "page_tree",
  "tenant_settings",
  "asset",
  "layout",
  "backend-logic",
  "auth_provider",
  "form",
  "form_version",
  "notification_email",
  // The site's old-path → new-path map (F4 D7/L44): one published document the edge reads. A platform type, not a
  // tenant content type — it needs no per-tenant schema row, which is why the edge can serve it for every tenant.
  "redirect",
]);

/** A platform document row: its type is one the platform owns. */
export const platformDocumentDtoSchema = documentRowSchema.extend({
  type: documentTypeDtoSchema,
});

/**
 * A content entry: its type is the **tenant's** content-type name, which the platform cannot enumerate.
 *
 * The name rule matches the server's own `validateContentTypeName`, so a row that could never have been created fails here too.
 */
export const contentEntryDtoSchema = documentRowSchema.extend({
  type: z.string().regex(/^[a-z0-9_]+$/, "content type names are lowercase snake_case"),
});

/** A platform document, for callers that need a typed row. */
export const documentDtoSchema = platformDocumentDtoSchema;

/** One generated image variant of an asset. */
export const assetVariantDtoSchema = z.object({
  url: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  format: z.string().optional(),
});

export const assetDtoSchema = platformDocumentDtoSchema
  .extend({
    type: z.literal("asset"),
  })
  .superRefine((asset, ctx) => {
    // The producer always writes `variants`; when present it must describe real variants rather than arbitrary JSON.
    const variants = asset.data.variants;
    if (variants === undefined) return;
    if (typeof variants !== "object" || variants === null || Array.isArray(variants)) {
      ctx.addIssue({ code: "custom", path: ["data", "variants"], message: "must be an object" });
      return;
    }
    for (const [key, value] of Object.entries(variants)) {
      if (!assetVariantDtoSchema.safeParse(value).success) {
        ctx.addIssue({
          code: "custom",
          path: ["data", "variants", key],
          message: "is not an asset variant",
        });
      }
    }
  });

export const assetsDtoSchema = z.array(assetDtoSchema);

/** A document that references another: where the reference lives and what it points at. */
export const inboundRefHitDtoSchema = z.object({
  id: z.string(),
  type: z.string(),
  key: z.string(),
  status: documentStatusDtoSchema,
  fieldPath: z.string(),
});

export const inboundRefHitsDtoSchema = z.array(inboundRefHitDtoSchema);

/** A reference resolved to its target document's display fields; null when the target is gone. */
export const resolvedDocumentRefDtoSchema = z.object({
  documentId: z.string(),
  type: z.string(),
  key: z.string(),
  status: documentStatusDtoSchema,
  label: z.string(),
  imageUrl: z.string().nullable(),
});

export const resolvedRefsDtoSchema = z.record(z.string(), resolvedDocumentRefDtoSchema.nullable());

/** A preview snapshot: the changeset that can be published to preview and promoted to live. */
export const contentSnapshotDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  label: z.string(),
  state: z.enum(["open", "promoted", "discarded"]),
  createdBy: z.string(),
  createdAt: z.string(),
  promotedAt: z.string().nullable(),
});

export const snapshotsDtoSchema = z.object({
  snapshots: z.array(contentSnapshotDtoSchema),
});

export const snapshotPublishDtoSchema = z.object({ published: z.number().int().nonnegative() });
export const snapshotPromoteDtoSchema = z.object({ promoted: z.number().int().nonnegative() });

/** An append-only edit-log row. */
export const documentOpDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  documentId: z.string(),
  serverVersion: z.number().int().nonnegative(),
  operation: z.string(),
  actorType: z.string(),
  actorId: z.string(),
  onBehalfOf: z.string().nullable(),
  taskId: z.string().nullable(),
  clientId: z.string().nullable(),
  clientSeq: z.number().int().nullable(),
  payload: z.record(z.string(), z.unknown()).nullable(),
  createdAt: z.string(),
});

export const documentOpsDtoSchema = z.object({
  documentId: z.string(),
  ops: z.array(documentOpDtoSchema),
});

/**
 * Tenant settings: the configuration the storefront reads at boot.
 *
 * The four nested blocks are tenant-authored envelopes (`seo`, `integrations`, `auth`, `branding`) validated by the PUT route, so
 * the wire declares them as records rather than restating those models here.
 */
export const tenantSettingsDtoSchema = z.object({
  /** Null when the org has never saved settings: the read synthesises defaults and creates no row. */
  id: z.string().nullable(),
  orgId: z.string(),
  slug: z.string().nullable(),
  locales: z.array(z.string()),
  defaultLocale: z.string(),
  seo: z.record(z.string(), z.unknown()),
  integrations: z.record(z.string(), z.unknown()),
  /**
   * The login configuration. Its three required members are pinned because a response that lost them would silently disable sign-in
   * while validating green; the optional provider labels stay loose.
   */
  auth: z
    .object({
      providers: z.array(z.string()),
      idpIds: z.record(z.string(), z.string()),
      allowPassword: z.boolean(),
    })
    .loose(),
  branding: z.record(z.string(), z.unknown()),
  extensions: z.array(z.string()),
  publishableKey: z.string().nullable(),
  agentBudget: z
    .object({
      runCeiling: z.number().int().positive().optional(),
      monthlyBudget: z.number().int().positive().optional(),
      warnAtPercent: z.number().int().min(1).max(100).optional(),
      inflightOnExhaustion: z.enum(["stop", "finish"]).optional(),
    })
    .nullable()
    .optional(),
  /**
   * Per-agent-type policy, keyed by catalogue type (F4 D5). Optional and nullable for the same reason `agentBudget`
   * is: a tenant that never capped one agent sends nothing, and the guard falls back to the org policy.
   */
  agentPolicies: agentPoliciesSchema.nullable().optional(),
});

/** One storefront content item: its id and the public fields the caller may read. */
export const publicContentItemDtoSchema = z.object({
  id: z.string(),
  data: z.record(z.string(), z.unknown()),
});

/** A page of storefront content. `nextOffset` is null on the last page. */
export const publicContentPageDtoSchema = z.object({
  items: z.array(publicContentItemDtoSchema),
  locale: z.string(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
  nextOffset: z.number().int().nonnegative().nullable(),
});

/** Reference lookups (mounted at `/api/documents`). */
export const documentRefRouteTable = {
  backrefs: {
    method: "GET",
    path: "/api/documents/ref-backrefs",
    response: inboundRefHitsDtoSchema,
  },
  resolveRefs: {
    method: "GET",
    path: "/api/documents/resolve-refs",
    response: resolvedRefsDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** Preview snapshots (mounted at `/api/documents`). */
export const documentSnapshotRouteTable = {
  createSnapshot: {
    method: "POST",
    path: "/api/documents/snapshots",
    response: contentSnapshotDtoSchema,
  },
  snapshots: { method: "GET", path: "/api/documents/snapshots", response: snapshotsDtoSchema },
  publishSnapshot: {
    method: "POST",
    path: "/api/documents/snapshots/:id/publish",
    response: snapshotPublishDtoSchema,
  },
  promoteSnapshot: {
    method: "POST",
    path: "/api/documents/snapshots/:id/promote",
    response: snapshotPromoteDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** The append-only edit log (mounted at `/api/documents`). */
export const documentOpRouteTable = {
  documentOps: {
    method: "GET",
    path: "/api/documents/document/:id/ops",
    response: documentOpsDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** Tenant settings (mounted at `/api/documents`). */
export const tenantSettingsRouteTable = {
  tenantSettings: {
    method: "GET",
    path: "/api/documents/tenant_settings/default",
    response: tenantSettingsDtoSchema,
  },
  updateTenantSettings: {
    method: "PUT",
    path: "/api/documents/tenant_settings/default",
    response: tenantSettingsDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** The public storefront content API: `:type` is the tenant's content type. */
export const storefrontContentRouteTable = {
  list: {
    method: "GET",
    path: "/api/storefront/content/:type",
    response: publicContentPageDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** The assets API (mounted at `/api/documents`), as descriptors. */
export const documentAssetRouteTable = {
  upload: { method: "POST", path: "/api/documents/assets/upload", response: assetDtoSchema },
  list: { method: "GET", path: "/api/documents/assets", response: assetsDtoSchema },
  get: { method: "GET", path: "/api/documents/assets/:assetId", response: assetDtoSchema },
  update: { method: "PUT", path: "/api/documents/assets/:assetId", response: assetDtoSchema },
  publish: {
    method: "PUT",
    path: "/api/documents/assets/:assetId/publish",
    response: assetDtoSchema,
  },
  remove: {
    method: "DELETE",
    path: "/api/documents/assets/:assetId",
    // The route answers through `deleted()`; the table says so rather than omitting the route.
    response: z.object({ deleted: z.literal(true) }),
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

export type DocumentDto = z.infer<typeof documentDtoSchema>;
export type AssetDto = z.infer<typeof assetDtoSchema>;

/** One field of a content type's model; the vocabulary is `@noname/documents`' `FieldType`, validated server-side. */
export const contentTypeFieldTypeSchema = z.enum([
  "text",
  "longText",
  "richText",
  "number",
  "boolean",
  "date",
  "media",
  "mediaList",
  "reference",
  "array",
  "json",
  "enum",
]);

export const contentTypeFieldSchema = z.object({
  key: z.string(),
  type: contentTypeFieldTypeSchema,
  required: z.boolean().default(false),
  isLocalizable: z.boolean().default(false),
  label: z.string().default(""),
  references: z.string().optional(),
  constraints: z.record(z.string(), z.unknown()).optional(),
  items: z.object({ type: contentTypeFieldTypeSchema }).optional(),
  options: z.array(z.string()).optional(),
  permissions: z.object({ read: z.array(z.string()), write: z.array(z.string()) }).optional(),
});

/** A content type's definition: the tenant's field model. */
export const contentTypeDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  // The wire envelope: the server validates field models against `@noname/documents`, so the contract asserts the shape both sides
  // actually exchange (a field list, each entry with a key and a type), and leaves the field-type vocabulary to that package.
  schema: z.object({
    fields: z.array(contentTypeFieldSchema),
  }),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const contentTypesDtoSchema = z.array(contentTypeDtoSchema);

export const contentEntriesDtoSchema = z.array(contentEntryDtoSchema);

/** A resolved content entry: the stored row merged with its locale/variant resolution, so the payload is schema-driven. */
export const resolvedContentDtoSchema = z.object({ type: z.string() }).loose();

export type ContentTypeDto = z.infer<typeof contentTypeDtoSchema>;

/** The content-types API (mounted at `/api/documents`). */
export const contentTypeRouteTable = {
  create: {
    method: "POST",
    path: "/api/documents/content-types",
    response: contentTypeDtoSchema,
  },
  list: {
    method: "GET",
    path: "/api/documents/content-types",
    response: contentTypesDtoSchema,
  },
  get: {
    method: "GET",
    path: "/api/documents/content-types/:name",
    response: contentTypeDtoSchema,
  },
  update: {
    method: "PUT",
    path: "/api/documents/content-types/:name",
    response: contentTypeDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** The content entries API (mounted at `/api/documents`; `:type` is the tenant's content type). */
export const contentRouteTable = {
  create: { method: "POST", path: "/api/documents/:type", response: contentEntryDtoSchema },
  list: { method: "GET", path: "/api/documents/:type", response: contentEntriesDtoSchema },
  search: {
    method: "GET",
    path: "/api/documents/:type/search",
    response: contentEntriesDtoSchema,
  },
  get: { method: "GET", path: "/api/documents/:type/:id", response: contentEntryDtoSchema },
  resolve: {
    method: "GET",
    path: "/api/documents/:type/:id/resolve",
    response: resolvedContentDtoSchema,
  },
  update: { method: "PUT", path: "/api/documents/:type/:id", response: contentEntryDtoSchema },
  publish: {
    method: "PUT",
    path: "/api/documents/:type/:id/publish",
    response: contentEntryDtoSchema,
  },
  remove: {
    method: "DELETE",
    path: "/api/documents/:type/:id",
    response: z.object({ deleted: z.literal(true) }),
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** A layout document: a platform row whose payload is the spec. */
export const layoutDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("layout"),
});

export const layoutsDtoSchema = z.array(layoutDtoSchema);

/** A layout resolved for a template/segment: the spec plus what it renders into. */
export const resolvedLayoutDtoSchema = z.object({
  templateName: z.string(),
  segment: z.string(),
  version: z.number().int().nonnegative(),
  spec: z.record(z.string(), z.unknown()),
  contentRef: z.string().nullable(),
  renderAs: layoutRenderAsSchema,
  shellRef: z.string().nullable(),
  /**
   * Spec dot-paths the resolver could not deliver (for example `root.children.0`), reported rather than dropped silently. The name
   * is the domain's; the comment says what is in it.
   */
  conflicts: z.array(z.string()),
});

export type LayoutDto = z.infer<typeof layoutDtoSchema>;
export type ResolvedLayoutDto = z.infer<typeof resolvedLayoutDtoSchema>;

/** A page document and the main page tree. */
export const pageDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("page"),
});

export const pageTreeDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("page_tree"),
});

/**
 * The site's redirect map (F4 D7). One platform document per site, keyed `main`.
 *
 * `data` stays a record here on purpose: the rules (`{rules: [{from, to, status, enabled}]}`) are the documents
 * model's own shape (`@noname/documents` `redirectMapSchema`), validated at the write path and read by the edge. A
 * copy of the rule schema in the contract package would be a second answer to "is this target safe", which is the
 * one question an open redirect turns on.
 */
export const redirectDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("redirect"),
});

/** The main tree as the editor reads it: ordered page refs with per-locale slugs. */
export const mainTreeViewDtoSchema = z.object({
  id: z.string(),
  status: documentStatusDtoSchema,
  pages: z.array(
    z.object({
      id: z.string(),
      slug: z.record(z.string(), z.string()),
      pageId: z.string(),
    }),
  ),
});

/** A URL resolved to its page and the layout/content it points at. */
export const resolvedRouteDtoSchema = z.object({
  pageId: z.string(),
  layoutRef: z.string(),
  contentRef: z.string(),
  locale: z.string(),
});

/** A routing page row: the key the URL is matched by and what it serves. */
export const routingPageViewDtoSchema = z.object({
  id: z.string(),
  key: z.string(),
  status: documentStatusDtoSchema,
  layoutRef: z.string(),
  contentRef: z.string(),
});

export const routingPagesDtoSchema = z.array(routingPageViewDtoSchema);

/** The layouts API (mounted at `/api/documents`). */
/** A document's live content as it was at one instant (SRV-CX-03). A snapshot, not a reference. */
export const documentVersionDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  documentId: z.string(),
  type: z.string(),
  key: z.string(),
  segment: z.string(),
  environment: z.string(),
  version: z.number(),
  data: z.record(z.string(), z.unknown()),
  meta: z.record(z.string(), z.unknown()),
  publishedAt: z.coerce.date(),
  publishedBy: z.string().nullable(),
});

export const layoutVersionsDtoSchema = z.object({ versions: z.array(documentVersionDtoSchema) });
export const layoutVersionAtDtoSchema = z.object({ version: documentVersionDtoSchema.nullable() });

export const layoutRouteTable = {
  create: { method: "POST", path: "/api/documents/layout", response: layoutDtoSchema },
  list: { method: "GET", path: "/api/documents/layout", response: layoutsDtoSchema },
  get: { method: "GET", path: "/api/documents/layout/:id", response: layoutDtoSchema },
  // What was live, and when (SRV-CX-03). `?at=<iso>` asks the second question.
  versions: {
    method: "GET",
    path: "/api/documents/layout/:id/versions",
    response: layoutVersionsDtoSchema,
  },
  versionAt: {
    method: "GET",
    path: "/api/documents/layout/:id/versions?at",
    response: layoutVersionAtDtoSchema,
  },
  update: { method: "PUT", path: "/api/documents/layout/:id", response: layoutDtoSchema },
  publish: {
    method: "PUT",
    path: "/api/documents/layout/:id/publish",
    response: layoutDtoSchema,
  },
  archive: {
    method: "PUT",
    path: "/api/documents/layout/:id/archive",
    response: layoutDtoSchema,
  },
  addVariant: {
    method: "PUT",
    path: "/api/documents/layout/:id/variants",
    response: layoutDtoSchema,
  },
  resolve: {
    method: "GET",
    path: "/api/documents/layout/:templateName/resolve",
    response: resolvedLayoutDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/** The pages API (mounted at `/api/documents`). */
export const pageRouteTable = {
  mainTree: {
    method: "GET",
    path: "/api/documents/page_tree/main",
    response: mainTreeViewDtoSchema,
  },
  upsertMainTree: {
    method: "PUT",
    path: "/api/documents/page_tree/main",
    response: pageTreeDtoSchema,
  },
  resolveByUrl: {
    method: "GET",
    path: "/api/documents/page_tree/resolve",
    response: resolvedRouteDtoSchema,
  },
  // The routing row for one page key, under the same `routing/pages` family as the read beside it.
  // It deliberately does NOT live at `/api/documents/page/:pageKey`: `page` is a registered content type, so that
  // shape is the generic content update (`contentRouteTable.update`), and Hono's first-match registration made the
  // two collide — a page entry save wrote a page-tree row and lost the content edit (DEF-WALKH-1).
  upsertPage: {
    method: "PUT",
    path: "/api/documents/routing/pages/:pageKey",
    response: pageDtoSchema,
  },
  routingPages: {
    method: "GET",
    path: "/api/documents/routing/pages",
    response: routingPagesDtoSchema,
  },
  routingPage: {
    method: "GET",
    path: "/api/documents/routing/pages/:pageKey",
    response: routingPageViewDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;

/**
 * The redirect map API (mounted at `/api/documents`).
 *
 * One row per site under the fixed key `main`, exactly like `page_tree`: the map is a singleton, so "which map is
 * live" is not a question about ordering. `upsert` is the human write **and** the agent apply target — both reach the
 * same content service, which is what makes a reviewer's edit and an agent's draft share one validation.
 */
export const redirectRouteTable = {
  get: { method: "GET", path: "/api/documents/redirect/main", response: redirectDtoSchema },
  upsert: { method: "PUT", path: "/api/documents/redirect/main", response: redirectDtoSchema },
  publish: {
    method: "PUT",
    path: "/api/documents/redirect/main/publish",
    response: redirectDtoSchema,
  },
} as const satisfies Record<
  string,
  { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; response: z.ZodTypeAny }
>;
