import { z } from "zod";

/**
 * Documents and their assets (CON-01).
 *
 * Covered so far: assets, content-types and content entries. Layouts, pages, snapshots and the remaining documents surfaces are
 * listed in `TODO_UNCONTRACTED`.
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
