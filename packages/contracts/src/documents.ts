import { z } from "zod";
import { layoutRenderAsSchema } from "./edge";

/**
 * Documents and their assets (CON-01).
 *
 * Covered so far: assets, content-types, content entries, layouts and pages. Snapshots, refs, storefront content, tenant settings and
 * document ops are listed in `TODO_UNCONTRACTED`.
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

/** A content type's definition: the tenant's field model. */
export const contentTypeDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  name: z.string(),
  // The wire envelope: the server validates field models against `@noname/documents`, so the contract asserts the shape both sides
  // actually exchange (a field list, each entry with a key and a type), and leaves the field-type vocabulary to that package.
  schema: z.object({
    fields: z.array(
      z.object({ key: z.string(), type: z.string(), required: z.boolean().optional() }).loose(),
    ),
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
export const layoutRouteTable = {
  create: { method: "POST", path: "/api/documents/layout", response: layoutDtoSchema },
  list: { method: "GET", path: "/api/documents/layout", response: layoutsDtoSchema },
  get: { method: "GET", path: "/api/documents/layout/:id", response: layoutDtoSchema },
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
  upsertPage: {
    method: "PUT",
    path: "/api/documents/page/:pageKey",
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
