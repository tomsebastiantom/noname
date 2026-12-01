import { z } from "zod";

/**
 * Documents and their assets (CON-01).
 *
 * This round covers the **assets** surface; the rest of the documents domain is larger and stays on `TODO_UNCONTRACTED`.
 *
 * An asset is a document of type `asset` — the shared row shape is declared once here and extended, which is why the asset schema is
 * an extension rather than a copy of fifteen fields.
 */
/** The document type vocabulary, mirroring `DocumentType` in the domain. */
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

export const documentEnvironmentDtoSchema = z.enum(["live", "preview"]);
export const documentStatusDtoSchema = z.enum(["draft", "published", "archived"]);

/** The row every document type shares. */
export const documentDtoSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  type: documentTypeDtoSchema,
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

/** One generated image variant of an asset. */
export const assetVariantDtoSchema = z.object({
  url: z.string(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  format: z.string().optional(),
});

export const assetDtoSchema = documentDtoSchema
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
