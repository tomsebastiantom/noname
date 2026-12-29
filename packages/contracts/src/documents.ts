import { z } from "zod";
import {
  historyChangeSchema,
  historyFilterQueryFields,
  resourceLifecycleSchema,
  resourceOwnerInputSchema,
} from "./history";
import { agentPoliciesSchema } from "./agent";
import { layoutRenderAsSchema } from "./edge";
import { cursorPageSchema, pageQueryFields } from "./pagination";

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

/**
 * Localized publication state of a content entry (LOCALE — one draft, per-locale published slices).
 *
 * `state` names the truth for one locale: never published, published and current, published with
 * later draft edits, disabled by tenant settings, or invalid/incomplete for its required fields.
 * It is derived from the published slices and the draft, never from the row-level `status` alone.
 */
export const contentLocalePublicationStateSchema = z.enum([
  "never_published",
  "published",
  "draft_changes",
  "disabled",
  "invalid",
]);

export const contentLocalePublicationDtoSchema = z.object({
  locale: z.string(),
  enabled: z.boolean(),
  state: contentLocalePublicationStateSchema,
  published: z.boolean(),
  hasDraftChanges: z.boolean(),
  /** Whether publishing just this locale would pass the required-field gate right now. */
  canPublish: z.boolean(),
  changedFields: z.array(z.string()),
  missingRequiredFields: z.array(z.string()),
  errors: z.array(z.string()),
  publishedAt: z.string().nullable(),
  /** The draft revision this locale slice was published from; null when never published. */
  publishedRevision: z.number().int().nullable(),
});

/** Shared / non-localizable values: one entry-wide published slice, so a change applies to every locale. */
export const contentSharedPublicationDtoSchema = z.object({
  published: z.boolean(),
  hasDraftChanges: z.boolean(),
  changedFields: z.array(z.string()),
  missingRequiredFields: z.array(z.string()),
  errors: z.array(z.string()),
  publishedAt: z.string().nullable(),
  publishedRevision: z.number().int().nullable(),
});

export const contentPublicationDtoSchema = z.object({
  defaultLocale: z.string(),
  /** The draft revision these states were computed from. */
  revision: z.number().int(),
  locales: z.array(contentLocalePublicationDtoSchema),
  shared: contentSharedPublicationDtoSchema,
});

/**
 * The body of `PUT /api/documents/:type/:id/publish`: an explicit locale set, `all`, or
 * `shared: true` (publish only the entry-wide shared slice, without selecting a locale carrier),
 * plus the reviewed revision.
 */
export const contentPublishRequestSchema = z
  .object({
    locales: z.array(z.string().min(1)).min(1).optional(),
    all: z.literal(true).optional(),
    shared: z.literal(true).optional(),
    expectedRevision: z.number().int().positive(),
  })
  .strict()
  .refine(
    (value) =>
      [value.locales !== undefined, value.all === true, value.shared === true].filter(Boolean)
        .length === 1,
    {
      message: "provide exactly one of locales, all: true, or shared: true",
      path: ["locales"],
    },
  );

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
  "route",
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
  // Platform-controlled admin registry (RFC 2026-12-17): reserved admin-only definitions, never tenant content.
  "admin_panel",
  "admin_route",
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
  /** Optimistic draft revision; publishing must cite the revision the editor reviewed. */
  revision: z.number().int().positive(),
  /** Per-locale and shared publication state (present on admin reads). */
  publication: contentPublicationDtoSchema.optional(),
});

/** Result of publishing an entry in selected locales (or all enabled locales). */
export const contentPublishResultDtoSchema = z.object({
  /** The entry after the publish, with its new per-locale publication state. */
  entry: contentEntryDtoSchema,
  /** Locale slices activated by this call, in tenant locale order. */
  publishedLocales: z.array(z.string()),
  /** Whether the shared slice was (re)published, applying to every published locale. */
  sharedPublished: z.boolean(),
});

export type ContentEntryDto = z.infer<typeof contentEntryDtoSchema>;
export type ContentPublishResultDto = z.infer<typeof contentPublishResultDtoSchema>;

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

/** One page of assets, in the shared `{ items, nextCursor }` envelope. */
export const assetsDtoSchema = cursorPageSchema(assetDtoSchema);

export const documentAssetListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

/** A document that references another: where the reference lives and what it points at. */
export const inboundRefHitDtoSchema = z.object({
  id: z.string(),
  type: z.string(),
  key: z.string(),
  status: documentStatusDtoSchema,
  fieldPath: z.string(),
});

export const inboundRefHitsDtoSchema = z.array(inboundRefHitDtoSchema);
/** One standard page of inbound references for `GET /api/documents/ref-backrefs`. */
export const inboundRefHitsPageDtoSchema = cursorPageSchema(inboundRefHitDtoSchema);
export const documentRefBackrefsQuerySchema = z.strictObject({
  documentId: z.string().min(1),
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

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

/** One page of preview changesets, newest first by `(createdAt DESC, id DESC)`. */
export const snapshotsDtoSchema = cursorPageSchema(contentSnapshotDtoSchema);

export const snapshotListQuerySchema = z.strictObject({
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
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
  /** Draft revision produced/applied by this operation, when it is a state-changing operation. */
  documentRevision: z.number().int().positive().nullable(),
  /** Draft revision a publish applied. */
  sourceRevision: z.number().int().positive().nullable(),
  /** Readable before/after changes; derived from the stored patch for older rows. */
  changes: z.array(historyChangeSchema),
  createdAt: z.string(),
});

export type DocumentOpDto = z.infer<typeof documentOpDtoSchema>;

/**
 * Any stored document row returned by the generic document trust routes: platform documents and
 * tenant content entries alike. `type` is not the platform-only enum here, and revision/publication
 * are present when the row comes from a real content row.
 */
export const documentRecordDtoSchema = documentRowSchema.extend({
  type: z.string().regex(/^[a-z0-9_]+$/, "document type names are lowercase snake_case"),
  revision: z.number().int().positive().optional(),
  publication: contentPublicationDtoSchema.optional(),
});

export type DocumentRecordDto = z.infer<typeof documentRecordDtoSchema>;

/** Publish lifecycle payload stored in `document_ops`: which locale/shared slices went live. */
export const documentPublishOpPayloadSchema = z.object({
  opType: z.literal("lifecycle"),
  action: z.literal("publish"),
  locales: z.array(z.string()).optional(),
  sharedPublished: z.boolean().optional(),
});

export type DocumentPublishOpPayload = z.infer<typeof documentPublishOpPayloadSchema>;

export const documentOpsDtoSchema = z.strictObject({
  ...cursorPageSchema(documentOpDtoSchema).shape,
  documentId: z.string(),
});

export type DocumentOpsDto = z.infer<typeof documentOpsDtoSchema>;

const optionalVersion = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .union([z.string().regex(/^(0|[1-9]\d*)$/, "must be a non-negative integer"), z.number().int()])
    .transform(Number)
    .refine((value) => Number.isSafeInteger(value) && value >= 0, "must be a non-negative integer")
    .optional(),
);

/** Query contract of the edit-log page: optional `from_version` filter + shared page fields. */
export const documentOpsQuerySchema = z.strictObject({
  from_version: optionalVersion,
  /** Replay reads default to ascending `serverVersion`; history reads request newest-first. */
  order: z.enum(["asc", "desc"]).optional(),
  ...historyFilterQueryFields,
  ...pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
});

export type DocumentOpsQuery = z.infer<typeof documentOpsQuerySchema>;

export const documentLifecycleDtoSchema = resourceLifecycleSchema;
export const documentOwnerInputSchema = resourceOwnerInputSchema;

/** The closed vocabulary for what a missing localized route does. */
export const MISSING_LOCALE_POLICIES = ["redirect", "not_found"] as const;
export type MissingLocalePolicy = (typeof MISSING_LOCALE_POLICIES)[number];
export const DEFAULT_MISSING_LOCALE_POLICY: MissingLocalePolicy = "not_found";

/** `redirect` falls back to the default-language canonical URL; `not_found` answers 404. */
export const missingLocalePolicySchema = z.enum(MISSING_LOCALE_POLICIES);

/** What disabling a locale would stop serving: published live routes and published content slices. */
export const siteLocaleUsageSchema = z.object({
  routes: z.number().int().nonnegative(),
  contentEntries: z.number().int().nonnegative(),
});
export type SiteLocaleUsage = z.infer<typeof siteLocaleUsageSchema>;

/** The locale configuration a tenant or platform admin reads and writes. */
export const siteLocaleSettingsDtoSchema = z.object({
  /** Enabled site locales in stored order. Empty when the tenant has not configured any yet. */
  locales: z.array(z.string()),
  /**
   * The explicit default site locale, or `null` when none is configured yet.
   *
   * `null` is a real answer, not an error: a tenant created before explicit defaults existed (or one
   * whose provisioning has not written one yet) has no default and serves no public site. The form
   * offers initial-set in that state; once configured, the default only moves through the guided
   * migration.
   */
  defaultLocale: z.string().nullable(),
  missingLocalePolicy: missingLocalePolicySchema,
  /** Per-enabled-locale impact, used by the disable confirmation. */
  usage: z.record(z.string(), siteLocaleUsageSchema).optional(),
  /**
   * Human-readable notes when a legacy stored configuration had to be normalized on read. The
   * panel shows these instead of silently repairing the row.
   */
  repairNotes: z.array(z.string()).optional(),
});
export type SiteLocaleSettingsDto = z.infer<typeof siteLocaleSettingsDtoSchema>;

/**
 * Editing locales/policy never changes a configured default; that is the separate guided migration
 * below. `defaultLocale` is accepted **only** for initial set (a tenant with no configured default
 * yet); with a configured default, a different value is refused and the migration is the path.
 *
 * `slug` claims a tenant's public identity when its settings document has none (the provisioning
 * site-init step writes it with the explicit default). It is accepted **whenever the stored slug is
 * absent** — independent of whether a default is already configured — and is only written in that
 * case. The value must equal the tenant's existing directory slug; a mismatch or absent directory row
 * is refused (use the site-domain endpoint to set/rename a host). An existing slug is never
 * overwritten here, and re-sending the stored slug is an idempotent repair (audit/purge/directory
 * stay with the site-domain chain).
 */
export const siteLocaleSettingsUpdateSchema = z
  .object({
    locales: z.array(z.string()),
    defaultLocale: z.string().optional(),
    missingLocalePolicy: missingLocalePolicySchema.optional(),
    slug: z.string().min(1).max(63).optional(),
  })
  .strict();
export type SiteLocaleSettingsUpdate = z.infer<typeof siteLocaleSettingsUpdateSchema>;

export const siteLocaleMigrationPreviewQuerySchema = z
  .object({ defaultLocale: z.string().min(1).max(35) })
  .strict();

/** One URL that changes when the default locale moves. */
export const siteLocaleMigrationRouteSchema = z.object({
  routeId: z.string(),
  path: z.string(),
  locale: z.string(),
  currentUrl: z.string(),
  nextUrl: z.string(),
  change: z.enum(["default_prefixed", "target_promoted"]),
});
export type SiteLocaleMigrationRouteDto = z.infer<typeof siteLocaleMigrationRouteSchema>;

export const siteLocaleMigrationConflictSchema = z.object({
  routeId: z.string(),
  path: z.string(),
  locale: z.string(),
  reason: z.string(),
});
export type SiteLocaleMigrationConflictDto = z.infer<typeof siteLocaleMigrationConflictSchema>;

/**
 * Guided default-locale change: the page shows how URL ownership moves, then confirms with the digest.
 * The digest pins the route/locale snapshot the operator reviewed; a change in between forces a re-preview.
 */
export const siteLocaleMigrationPreviewSchema = z.object({
  currentDefaultLocale: z.string(),
  targetDefaultLocale: z.string(),
  digest: z.string().min(1),
  counts: z.object({
    totalRoutes: z.number().int().nonnegative(),
    defaultRoutesPrefixed: z.number().int().nonnegative(),
    targetRoutesPromoted: z.number().int().nonnegative(),
    routesUnchanged: z.number().int().nonnegative(),
    unprefixedUrlsReplaced: z.number().int().nonnegative(),
    unprefixedUrlsBecomingMissing: z.number().int().nonnegative(),
    conflicts: z.number().int().nonnegative(),
  }),
  /** Changed routes in public-URL order; capped so a large site cannot make the preview unbounded. */
  changes: z.array(siteLocaleMigrationRouteSchema),
  changesTruncated: z.boolean(),
  conflicts: z.array(siteLocaleMigrationConflictSchema),
});
export type SiteLocaleMigrationPreviewDto = z.infer<typeof siteLocaleMigrationPreviewSchema>;

export const siteLocaleMigrationRequestSchema = z
  .object({
    defaultLocale: z.string().min(1).max(35),
    digest: z.string().min(1),
  })
  .strict();
export type SiteLocaleMigrationRequest = z.infer<typeof siteLocaleMigrationRequestSchema>;

/**
 * Tenant settings: the configuration the storefront reads at boot.
 *
 * The four nested blocks are tenant-authored envelopes (`seo`, `integrations`, `auth`, `branding`) validated by the PUT route, so
 * the wire declares them as records rather than restating those models here.
 */
export const tenantSettingsDtoSchema = z.object({
  /** Null when the org has never saved settings: the read returns defaults and creates no row. */
  id: z.string().nullable(),
  orgId: z.string(),
  slug: z.string().nullable(),
  /** Enabled site locales; empty when none has been configured (never synthesised on read). */
  locales: z.array(z.string()),
  /**
   * The explicit default site locale, or `null` when none is configured.
   *
   * The read never invents a default: a tenant without one is not served publicly until an explicit
   * default exists in its stored locales.
   */
  defaultLocale: z.string().nullable(),
  /** Optional on old rows: absent means the platform default (`not_found`). */
  missingLocalePolicy: missingLocalePolicySchema.optional(),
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
  /**
   * Per-agent-type policy, keyed by catalogue type (F4 D5): only `actionsPerRun` remains. Token, rate,
   * concurrency and model allowlist limits are owned by the `llm` policy (RFC-LLM-PROVIDER-KEYS-MODELS-AND-LIMITS),
   * not by this legacy tenant-settings document; stored dev documents with the old `agentBudget`,
   * `agentRuntimePolicy` or old `agentPolicies` limit fields are ignored/reset.
   */
  agentPolicies: agentPoliciesSchema.nullable().optional(),
});

/** One storefront content item: its id and the public fields the caller may read. */
export const publicContentItemDtoSchema = z.object({
  id: z.string(),
  data: z.record(z.string(), z.unknown()),
});

/** A page of storefront content; `locale` is a domain extra beside the shared page fields. */
export const publicContentPageDtoSchema = z.strictObject({
  ...cursorPageSchema(publicContentItemDtoSchema).shape,
  locale: z.string(),
});

/** Query contract of the public storefront collection: filters + shared page fields. */
export const storefrontContentQuerySchema = z.strictObject({
  locale: z.string().optional(),
  collection: z.string().optional(),
  q: z.string().max(160).optional(),
  ...pageQueryFields({ defaultLimit: 24, maxLimit: 100 }),
});

export type StorefrontContentQuery = z.infer<typeof storefrontContentQuerySchema>;

/** Reference lookups (mounted at `/api/documents`). */
export const documentRefRouteTable = {
  backrefs: {
    method: "GET",
    path: "/api/documents/ref-backrefs",
    query: documentRefBackrefsQuerySchema,
    response: inboundRefHitsPageDtoSchema,
  },
  resolveRefs: {
    method: "GET",
    path: "/api/documents/resolve-refs",
    response: resolvedRefsDtoSchema,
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
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

/** The append-only edit log (mounted at `/api/documents`). */
export const documentOpRouteTable = {
  documentOps: {
    method: "GET",
    path: "/api/documents/document/:id/ops",
    query: documentOpsQuerySchema,
    response: documentOpsDtoSchema,
  },
  documentLifecycle: {
    method: "GET",
    path: "/api/documents/document/:id/lifecycle",
    response: documentLifecycleDtoSchema,
  },
  documentUnarchive: {
    method: "POST",
    path: "/api/documents/document/:id/unarchive",
    response: documentRecordDtoSchema,
  },
  documentOwner: {
    method: "PUT",
    path: "/api/documents/document/:id/owner",
    response: documentLifecycleDtoSchema,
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
  siteLocales: {
    method: "GET",
    path: "/api/documents/tenant_settings/locales",
    response: siteLocaleSettingsDtoSchema,
  },
  updateSiteLocales: {
    method: "PUT",
    path: "/api/documents/tenant_settings/locales",
    response: siteLocaleSettingsDtoSchema,
  },
  previewDefaultLocale: {
    method: "GET",
    path: "/api/documents/tenant_settings/default-locale/preview",
    query: siteLocaleMigrationPreviewQuerySchema,
    response: siteLocaleMigrationPreviewSchema,
  },
  migrateDefaultLocale: {
    method: "POST",
    path: "/api/documents/tenant_settings/default-locale/migrate",
    response: siteLocaleSettingsDtoSchema,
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

/**
 * The platform operator's locale override: the same locale service, addressed at another tenant.
 * Platform permissions, a real non-deleted tenant and the same validation as the tenant routes.
 */
export const platformOrgLocaleRouteTable = {
  read: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/locales",
    response: siteLocaleSettingsDtoSchema,
  },
  update: {
    method: "PUT",
    path: "/api/platform/tenants/:orgId/locales",
    response: siteLocaleSettingsDtoSchema,
  },
  previewDefaultLocale: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/locales/default-locale/preview",
    query: siteLocaleMigrationPreviewQuerySchema,
    response: siteLocaleMigrationPreviewSchema,
  },
  migrateDefaultLocale: {
    method: "POST",
    path: "/api/platform/tenants/:orgId/locales/default-locale/migrate",
    response: siteLocaleSettingsDtoSchema,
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

/** The public storefront content API: `:type` is the tenant's content type. */
export const storefrontContentRouteTable = {
  list: {
    method: "GET",
    path: "/api/storefront/content/:type",
    response: publicContentPageDtoSchema,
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
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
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
/** One standard page of content types (`name`, then `id`, ascending). */
export const contentTypesPageDtoSchema = cursorPageSchema(contentTypeDtoSchema);
export const contentTypeListQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);

/** `GET /api/documents/:type` is a standard cursor page; there is no offset/limit-array shape. */
export const CONTENT_ENTRY_LIST_DEFAULT_LIMIT = 50;
export const CONTENT_ENTRY_LIST_MAX_LIMIT = 200;
export const contentEntriesQuerySchema = z
  .strictObject({
    ...pageQueryFields({
      defaultLimit: CONTENT_ENTRY_LIST_DEFAULT_LIMIT,
      maxLimit: CONTENT_ENTRY_LIST_MAX_LIMIT,
    }),
    /**
     * Exact scalar lookup inside one content type: `data->>dataField = dataValue`. Both fields are
     * present together. This is what auth settings (`provider_key`) and editor preferences
     * (`userId`) use so they never walk every page of a growing type looking for one row.
     */
    dataField: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "dataField must be a top-level field name")
      .optional(),
    dataValue: z.string().min(1).max(512).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.dataField === undefined) !== (value.dataValue === undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "dataField and dataValue must be provided together",
        path: [value.dataField === undefined ? "dataField" : "dataValue"],
      });
    }
  });
export const contentEntriesPageDtoSchema = cursorPageSchema(contentEntryDtoSchema);
export type ContentEntriesPageDto = z.infer<typeof contentEntriesPageDtoSchema>;

/**
 * The Content entries admin list (L10, Content UX D4/D5).
 *
 * It is deliberately a view DTO, not a `ContentEntryDto`: the grid only needs these seven fields.
 * Embedding `data`, `meta`, publication slices or a total is a contract failure.
 */
export const contentAdminEntryDtoSchema = z.strictObject({
  id: z.string(),
  type: z.string(),
  label: z.string(),
  status: documentStatusDtoSchema,
  collectionId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type ContentAdminEntryDto = z.infer<typeof contentAdminEntryDtoSchema>;

export const contentAdminEntrySortSchema = z.enum([
  "updatedAt",
  "createdAt",
  "type",
  "label",
  "relevance",
]);
export type ContentAdminEntrySort = z.infer<typeof contentAdminEntrySortSchema>;

export const contentAdminEntryDirectionSchema = z.enum(["asc", "desc"]);
export type ContentAdminEntryDirection = z.infer<typeof contentAdminEntryDirectionSchema>;

export const contentAdminEntriesPageDtoSchema = cursorPageSchema(contentAdminEntryDtoSchema);
export type ContentAdminEntriesPageDto = z.infer<typeof contentAdminEntriesPageDtoSchema>;

export const CONTENT_ADMIN_DEFAULT_LIMIT = 50;
export const CONTENT_ADMIN_MAX_LIMIT = 100;

/**
 * Accept both common multi-value query encodings: repeated `type=page&type=product` (the HTTP
 * layer passes the repeated values as an array) and comma-separated `type=page,product`.
 * Normalisation de-duplicates and sorts, so two equivalent requests share one cursor binding.
 */
function normalizeAdminEntryTypes(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" && !Array.isArray(value)) return value;
  const raw = Array.isArray(value) ? value : [value];
  if (!raw.every((item) => typeof item === "string")) return value;
  const parts = raw
    .flatMap((item) => String(item).split(","))
    .map((item) => item.trim())
    .filter(Boolean);
  if (parts.length === 0) return undefined;
  return [...new Set(parts)].sort();
}

/**
 * Query contract for `GET /api/admin/content/entries`.
 *
 * - `q` is a trimmed optional lexical query (plain text; no field-expression language).
 * - `type` is an OR-list of tenant content-type names.
 * - `status` is the entry row status (`draft | published | archived`).
 * - `folder` is a collection id; the store includes its whole descendant subtree.
 * - `sort` defaults to `updatedAt`; with `q` the default is `relevance` (forbidden without `q`).
 * - `direction` defaults to DESC, except `type` and `label` default to ASC (A-Z).
 * - `limit` defaults 50, valid larger values cap at 100; `cursor` is opaque and bound to
 *   the normalised filters/search/sort (never to limit).
 */
export const contentAdminEntriesQuerySchema = z
  .object({
    ...pageQueryFields({
      defaultLimit: CONTENT_ADMIN_DEFAULT_LIMIT,
      maxLimit: CONTENT_ADMIN_MAX_LIMIT,
    }),
    q: z.preprocess(
      (value) => (typeof value === "string" ? value.trim() || undefined : value),
      z.string().max(200).optional(),
    ),
    type: z.preprocess(
      normalizeAdminEntryTypes,
      z
        .array(z.string().regex(/^[a-z0-9_]+$/, "content type names are lowercase snake_case"))
        .max(50)
        .optional(),
    ),
    status: documentStatusDtoSchema.optional(),
    folder: z.preprocess(
      (value) => (value === "" || value === null ? undefined : value),
      z.string().uuid().optional(),
    ),
    locale: optionalQueryText(35),
    sort: contentAdminEntrySortSchema.optional(),
    direction: contentAdminEntryDirectionSchema.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.sort === "relevance" && !value.q) {
      ctx.addIssue({
        code: "custom",
        path: ["sort"],
        message: "relevance sort requires a non-empty q",
      });
    }
  })
  .transform((value) => {
    const q = value.q ?? null;
    const sort = value.sort ?? (q ? ("relevance" as const) : ("updatedAt" as const));
    const direction =
      value.direction ??
      (sort === "type" || sort === "label" ? ("asc" as const) : ("desc" as const));
    return {
      q,
      types: value.type ?? [],
      status: value.status ?? null,
      folder: value.folder ?? null,
      locale: value.locale ?? null,
      sort,
      direction,
      limit: value.limit,
      cursor: value.cursor ?? null,
    };
  });

export type ContentAdminEntriesQuery = z.infer<typeof contentAdminEntriesQuerySchema>;

/** The admin Content entries API (mounted directly at `/api/admin/content`). */
export const adminContentRouteTable = {
  entries: {
    method: "GET",
    path: "/api/admin/content/entries",
    response: contentAdminEntriesPageDtoSchema,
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
    query: contentTypeListQuerySchema,
    response: contentTypesPageDtoSchema,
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
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

/** The content entries API (mounted at `/api/documents`; `:type` is the tenant's content type). */
export const contentRouteTable = {
  create: { method: "POST", path: "/api/documents/:type", response: contentEntryDtoSchema },
  list: {
    method: "GET",
    path: "/api/documents/:type",
    response: contentEntriesPageDtoSchema,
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
    response: contentPublishResultDtoSchema,
  },
  archive: {
    method: "PUT",
    path: "/api/documents/:type/:id/archive",
    response: contentEntryDtoSchema,
  },
  remove: {
    method: "DELETE",
    path: "/api/documents/:type/:id",
    response: z.object({ deleted: z.literal(true) }),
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

/** A layout document: a platform row whose payload is the spec. */
export const layoutDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("layout"),
});

/** Trimmed optional query text: blank is the same as absent. */
function optionalQueryText(max: number) {
  return z.preprocess(
    (value) =>
      typeof value === "string" ? value.trim() || undefined : value === null ? undefined : value,
    z.string().max(max).optional(),
  );
}

/** Empty/absent status from an HTML select is "any status". */
const optionalStatusQuery = z.preprocess(
  (value) => (value === "" || value === null ? undefined : value),
  documentStatusDtoSchema.optional(),
);

export const LAYOUT_LIST_DEFAULT_LIMIT = 50;
export const LAYOUT_LIST_MAX_LIMIT = 200;

/**
 * Query contract for `GET /api/documents/layout`.
 *
 * A layout list is a standard cursor page (`limit` + opaque `cursor` -> `{items, nextCursor}`),
 * ordered by template name ASC with the row id as tie-breaker. Domain filters: `q` (template
 * name/content ref), `status`, `segment` and the exact `templateName` lookup the editor uses.
 */
export const layoutListQuerySchema = z
  .object({
    ...pageQueryFields({
      defaultLimit: LAYOUT_LIST_DEFAULT_LIMIT,
      maxLimit: LAYOUT_LIST_MAX_LIMIT,
    }),
    q: optionalQueryText(200),
    templateName: optionalQueryText(200),
    segment: optionalQueryText(100),
    status: optionalStatusQuery,
  })
  .strict();

export type LayoutListQuery = z.infer<typeof layoutListQuerySchema>;
export const layoutListPageDtoSchema = cursorPageSchema(layoutDtoSchema);
export type LayoutListPageDto = z.infer<typeof layoutListPageDtoSchema>;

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

/**
 * A route: one public URL path in one locale, rendered by a layout and optional content entry.
 *
 * A route is a platform-owned document (`type: "route"`); authored `page` content entries are a tenant content
 * type and can never share a row with it. The path is stored normalized (leading slash, no trailing slash).
 */
export const routeDataDtoSchema = z.object({
  path: z.string().min(1),
  locale: z.string().min(1),
  layoutRef: z.string().min(1),
  contentRef: z.string().nullable(),
  /** Stable translation-group identity; omitted on rows written before the key existed. */
  translationKey: z.string().optional(),
});

export const routeDtoSchema = platformDocumentDtoSchema.extend({
  type: z.literal("route"),
  data: routeDataDtoSchema,
});

export type RouteDto = z.infer<typeof routeDtoSchema>;

export const ROUTE_LIST_DEFAULT_LIMIT = 50;
export const ROUTE_LIST_MAX_LIMIT = 200;

/**
 * Query contract for `GET /api/documents/routes`.
 *
 * Standard cursor page (`limit` + opaque `cursor` -> `{items, nextCursor}`), newest updated first
 * with the row id as tie-breaker. Domain filters: `q` across path/layout/content,
 * `status`, exact `layoutRef` and `locale`.
 */
export const routeListQuerySchema = z
  .object({
    ...pageQueryFields({
      defaultLimit: ROUTE_LIST_DEFAULT_LIMIT,
      maxLimit: ROUTE_LIST_MAX_LIMIT,
    }),
    q: optionalQueryText(200),
    status: optionalStatusQuery,
    layoutRef: optionalQueryText(200),
    locale: optionalQueryText(35),
  })
  .strict();

export type RouteListQuery = z.infer<typeof routeListQuerySchema>;
export const routeListPageDtoSchema = cursorPageSchema(routeDtoSchema);
export type RouteListPageDto = z.infer<typeof routeListPageDtoSchema>;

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

/** A URL resolved to its published route and the layout/content it points at. */
export const resolvedRouteDtoSchema = z.object({
  routeId: z.string(),
  path: z.string(),
  locale: z.string(),
  layoutRef: z.string(),
  contentRef: z.string().nullable(),
});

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

export const layoutVersionsPageDtoSchema = cursorPageSchema(documentVersionDtoSchema);
export const layoutVersionsQuerySchema = z.strictObject(
  pageQueryFields({ defaultLimit: 50, maxLimit: 200 }),
);
export const layoutVersionAtDtoSchema = z.object({ version: documentVersionDtoSchema.nullable() });

export const layoutRouteTable = {
  create: { method: "POST", path: "/api/documents/layout", response: layoutDtoSchema },
  list: { method: "GET", path: "/api/documents/layout", response: layoutListPageDtoSchema },
  get: { method: "GET", path: "/api/documents/layout/:id", response: layoutDtoSchema },
  // What was live, and when (SRV-CX-03). `?at=<iso>` asks the second question.
  versions: {
    method: "GET",
    path: "/api/documents/layout/:id/versions",
    query: layoutVersionsQuerySchema,
    response: layoutVersionsPageDtoSchema,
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
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;

/**
 * The routes API (mounted at `/api/documents`).
 *
 * `resolve` is registered before `:id` so the literal cannot be read as a route id. Routes are reserved platform
 * documents, so this family never shadows the generic `page` content API.
 */
export const routeRouteTable = {
  list: { method: "GET", path: "/api/documents/routes", response: routeListPageDtoSchema },
  create: { method: "POST", path: "/api/documents/routes", response: routeDtoSchema },
  resolve: {
    method: "GET",
    path: "/api/documents/routes/resolve",
    response: resolvedRouteDtoSchema,
  },
  get: { method: "GET", path: "/api/documents/routes/:id", response: routeDtoSchema },
  update: { method: "PUT", path: "/api/documents/routes/:id", response: routeDtoSchema },
  remove: {
    method: "DELETE",
    path: "/api/documents/routes/:id",
    response: z.object({ deleted: z.literal(true) }),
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

/**
 * The redirect map API (mounted at `/api/documents`).
 *
 * One row per site under the fixed key `main`: the map is a singleton, so "which map is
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
  {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: z.ZodTypeAny;
    response: z.ZodTypeAny;
  }
>;
