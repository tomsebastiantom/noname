import { sql } from "drizzle-orm";
import {
  bigint,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX } from "../../kernel/documents/notification-template-key";

/** Postgres full-text vector for the admin content projection (no built-in Drizzle column type). */
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

// Unified documents domain — ONE table owns every versioned JSON document.
//
// Every document-type is just a ROW here, discriminated by `type`:
//   "content"        -> a content entry (product, page, blog, faq, ...)
//   "content_type"   -> a content-type schema definition
//   "route"          -> public URL path + locale -> layout + optional content entry
//   "tenant_settings"-> per-tenant config (locales, SEO defaults, integrations)
//   "asset"          -> media metadata (binary lives in R2, never here)
//   "layout"         -> json-render template; default stores full spec, variants store overrides
//   "backend-logic"  -> future JSON-defined flows
//
// The shared envelope (key, version, status, segment, base_version) is identical
// for all types, but each TYPE keeps its OWN version / status / cache-key / events.
// Type-specific fields live in `data` JSONB, validated by the type's schema.
// Adding a type = one `documentTypes` row + one handler; NO migration, NO new table.

export const documentStatus = pgEnum("document_status", ["draft", "published", "archived"]);

/**
 * A preview changeset (PREVIEW-IMPLEMENTATION-PLAN §2.1): one row groups every document published to
 * preview together, so a page never renders new structure with old data. Promoting copies the set to
 * live in one transaction; the drafts are never mutated by either operation.
 */
export const contentSnapshots = pgTable(
  "content_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    label: text("label").notNull(),
    /** open | promoted | discarded */
    state: text("state").notNull().default("open"),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    promotedAt: timestamp("promoted_at", { withTimezone: true }),
  },
  (t) => [
    index("content_snapshots_org_state").on(t.orgId, t.state),
    // Snapshot history keyset: `(org_id, created_at DESC, id DESC)` (RFC-API-PAGINATION §4).
    index("content_snapshots_org_created_id_idx").on(t.orgId, t.createdAt.desc(), t.id.desc()),
  ],
);

/**
 * What was live, and when (SRV-CX-03).
 *
 * Publishing used to only flip `status` on the row, and editing that row changed what visitors saw — so "what was live at time T" could not be reconstructed: the
 * previous content was gone. A publish now writes an immutable copy here, inside the same transaction as the flip, so history is a fact rather than a hope.
 *
 * The row keeps its `data` for live reads (that is the fast path); this table is the record.
 */
export const documentVersions = pgTable(
  "document_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    documentId: uuid("document_id").notNull(),
    type: text("type").notNull(),
    key: text("key").notNull(),
    segment: text("segment").notNull().default("default"),
    environment: text("environment").notNull().default("live"),
    /** The document's optimistic-concurrency version at the moment it went live. */
    version: integer("version").notNull(),
    data: jsonb("data").notNull(),
    meta: jsonb("meta").default({}),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    publishedBy: text("published_by"),
  },
  (t) => [
    // "the history of this document", newest first.
    index("document_versions_document_idx").on(t.documentId, t.publishedAt),
    // Layout history keyset page: `(document_id, published_at DESC, id DESC)` — the id tie makes the
    // order total when two versions share a microsecond, and matches the cursor the route emits.
    index("document_versions_document_published_id_idx").on(
      t.documentId,
      t.publishedAt.desc(),
      t.id.desc(),
    ),
    // "what was live for this tenant at time T".
    index("document_versions_org_time_idx").on(t.orgId, t.publishedAt),
  ],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    // Document-type key from the URL `/api/documents/:type`:
    //   "layout"            -> a json-render template
    //   "content_type"      -> a content-type schema definition
    //   "product"/"page"/... -> a content entry (any content type)
    type: text("type").notNull(),
    // Primary lookup key within the type:
    //   content -> the entry's internal UUID id
    //   layout  -> templateName
    //   asset   -> assetId
    //   tenant_settings -> "default"
    key: text("key").notNull(),
    version: integer("version").notNull().default(1),
    // Optimistic revision of the working (draft) document. Every draft write bumps it; publishing a locale reads the
    // revision the editor reviewed and refuses to publish a newer draft (`document_publications.source_version`).
    revision: integer("revision").notNull().default(1),
    // Which shape of `data` this row was written against (DOC-01). `version` is optimistic concurrency — two rows at the same version can have
    // different shapes — so a reader needs this to interpret an old document instead of guessing.
    schemaVersion: integer("schema_version").notNull().default(1),
    // Variant axis for layout (segment). "default" for content.
    segment: text("segment").notNull().default("default"),
    /**
     * Preview seam (PREVIEW-IMPLEMENTATION-PLAN P0): `live` or `preview`. Every read path must pass it
     * explicitly; a preview document must be invisible to a live read even by id.
     */
    environment: text("environment").notNull().default("live"),
    /** The preview snapshot a row was published into; null on live rows and on plain drafts. */
    snapshotId: uuid("snapshot_id"),
    status: documentStatus("status").notNull().default("draft"),
    // Layout variant lineage: the version of the default template this variant's
    // overrides were written against. Used for conflict detection when the default
    // structure shifts under a variant's override paths. Null for content/default.
    baseVersion: integer("base_version"),
    // Type-specific fields + cross-document references (ids/keys). Validated by
    // the type's schema in `documentTypes` (or the override model for layouts).
    data: jsonb("data").notNull(),
    meta: jsonb("meta").default({}),
    // CMS folder for scoped access (content entries + layouts). Phase F1: flat folders only.
    collectionId: uuid("collection_id"),
    ownerType: text("owner_type"),
    ownerId: text("owner_id"),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    // Only one published version per layout template/segment/tenant. Content
    // rows are excluded so a published product doesn't collide with this rule.
    publishedUnique: uniqueIndex("documents_published_unique")
      .on(t.orgId, t.type, t.key, t.segment, t.environment, t.status)
      .where(sql`${t.status} = 'published' AND ${t.type} = 'layout'`),
    /**
     * One live, non-archived `notification_email` row per normalised `template_key` in a tenant.
     *
     * The provisioning ensurer's advisory lock only serialises the ensurer; tenant content
     * create/update/publish and preview promotion write the same rows without it. This partial
     * unique index is the durable invariant for those writers. The `template_key` lives in `data`
     * (the row `key` is a per-row UUID), so the index is on `lower(btrim(...))` with the ECMAScript
     * trim whitespace set (space, tabs/newlines, NBSP and Unicode spaces): `welcome`, ` Welcome `,
     * `WELCOME` and a legacy `"\twelcome"` are the same template in the index, the backfill, the
     * ensurer, the loader and the seeder. Empty/missing keys, preview copies, archived rows and
     * other document types are outside the index — archived rows stay archived and free the key
     * for a later replacement.
     */
    notificationEmailLiveKeyUnique: uniqueIndex(NOTIFICATION_EMAIL_TEMPLATE_KEY_INDEX)
      .on(
        t.orgId,
        sql`lower(btrim(${t.data}->>'template_key', U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF'))`,
      )
      .where(
        sql`${t.type} = 'notification_email' AND ${t.environment} = 'live' AND ${t.status} <> 'archived' AND btrim(${t.data}->>'template_key', U&'\\0009\\000A\\000B\\000C\\000D\\0020\\00A0\\1680\\2000\\2001\\2002\\2003\\2004\\2005\\2006\\2007\\2008\\2009\\200A\\2028\\2029\\202F\\205F\\3000\\FEFF') <> ''`,
      ),
    tenantTypeKey: uniqueIndex("documents_tenant_type_key").on(
      t.orgId,
      t.type,
      t.key,
      t.segment,
      t.environment,
    ),
    tenantType: index("documents_tenant_type").on(t.orgId, t.type),
    snapshotIdx: index("documents_snapshot_idx").on(t.snapshotId),
    orgCollectionIdx: index("documents_org_collection_idx").on(t.orgId, t.collectionId),
    orgStatusIdx: index("documents_org_status_idx").on(t.orgId, t.status),
    /**
     * Asset library keyset: `org_id = ? AND type = 'asset' ORDER BY created_at DESC, id ASC`.
     * The tie-breaker direction is part of the cursor contract, so it is indexed explicitly.
     */
    orgTypeCreatedId: index("documents_org_type_created_id_idx").on(
      t.orgId,
      t.type,
      t.created_at.desc(),
      t.id,
    ),
    /**
     * Published storefront-content keyset: `org_id, type, status = 'published', environment = 'live'`,
     * then `ORDER BY created_at DESC, id ASC` (with optional collection/search filters on top).
     */
    orgTypeStatusEnvCreatedId: index("documents_org_type_status_env_created_id_idx").on(
      t.orgId,
      t.type,
      t.status,
      t.environment,
      t.created_at.desc(),
      t.id,
    ),
    /**
     * Access-summary direct-document keyset: candidate ids of live rows ordered by
     * `(key COLLATE "C", id)`. `COLLATE "C"` is UTF-8 byte order and matches the auth scope's
     * SQL-order comparator, so the ORDER BY and the cursor predicate can both use this index.
     */
    liveKeyId: index("documents_live_key_id_idx").on(
      t.orgId,
      t.environment,
      sql`${t.key} COLLATE "C"`,
      t.id,
    ),
    /**
     * Storefront slug -> owning tenant. `findOrgIdByStoreSlug` deliberately does not filter by
     * orgId (it is the lookup that *discovers* the org), so no org-scoped index can serve it — the
     * expression has to be indexed directly. Without this, the slug was a filter applied to every
     * tenant_settings row, so the cost of resolving a store grew with the number of tenants.
     *
     * Partial, so it only covers tenant_settings rows and stays small; unique, because a slug must
     * identify exactly one store. The service also checks for an existing owner, but that check
     * reads and then writes in separate statements, so two concurrent claims could both pass it —
     * the unique index is what actually makes the constraint hold.
     */
    storeSlugUnique: uniqueIndex("documents_store_slug_unique")
      .on(sql`(${t.data}->>'slug')`)
      .where(sql`${t.type} = 'tenant_settings' AND ${t.key} = 'default'`),
    /**
     * One live (or draft) route per canonical path + locale + environment. `route` is a reserved platform type;
     * `page` is authored content and has no route row. The index is also the storefront lookup index: the resolver
     * queries `(org_id, environment, path, locale)` with `type = 'route'` and `status = 'published'`, both implied
     * by this partial index. Archived rows are excluded so the same path can be re-created later.
     */
    routePathUnique: uniqueIndex("documents_route_path_unique")
      .on(t.orgId, t.environment, sql`(${t.data}->>'path')`, sql`(${t.data}->>'locale')`)
      .where(sql`${t.type} = 'route' AND ${t.status} <> 'archived'`),
    /**
     * Routes admin list: newest-updated first, row id as the tie-breaker (RFC-API-PAGINATION §4).
     * The status and layout variants match the two offered filters; all are partial to `route`
     * rows so the polymorphic table pays no cost for them.
     */
    routeListUpdated: index("documents_routes_admin_list_idx")
      .on(t.orgId, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'route'`),
    routeListStatus: index("documents_routes_admin_status_list_idx")
      .on(t.orgId, t.status, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'route'`),
    routeListLayout: index("documents_routes_admin_layout_list_idx")
      .on(t.orgId, sql`(${t.data}->>'layoutRef')`, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'route'`),
    /**
     * Layouts admin list: template name ASC, row id ASC. Segment/status variants match the
     * offered filters, all partial to `layout` rows.
     */
    layoutListName: index("documents_layouts_admin_list_idx")
      .on(t.orgId, t.key, t.id)
      .where(sql`${t.type} = 'layout'`),
    layoutListStatus: index("documents_layouts_admin_status_list_idx")
      .on(t.orgId, t.status, t.key, t.id)
      .where(sql`${t.type} = 'layout'`),
    layoutListSegment: index("documents_layouts_admin_segment_list_idx")
      .on(t.orgId, t.segment, t.key, t.id)
      .where(sql`${t.type} = 'layout'`),
    /**
     * Forms admin list: non-archived forms, newest updated first with the row id tie-breaker.
     * Partial to form rows so the polymorphic table pays no cost for other document families.
     */
    formListUpdated: index("documents_forms_admin_updated_id_idx")
      .on(t.orgId, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'form' AND ${t.status} <> 'archived'`),
    /**
     * Workflow token management list: the displayed record `createdAt` DESC, token id DESC.
     * The expression matches the SQL keyset query exactly and is partial to token rows.
     */
    workflowTokenList: index("documents_workflow_tokens_admin_list_idx")
      .on(t.orgId, sql`(${t.data}->>'createdAt') DESC NULLS LAST`, t.key.desc())
      .where(sql`${t.type} = 'workflow_token'`),
    /**
     * Platform-owned admin registry lists: newest updated first with the row id tie-breaker, for
     * `admin_panel` and `admin_route` rows. A published-definition manifest reads the same family
     * through the small published partial indexes below.
     */
    adminPanelListUpdated: index("documents_platform_admin_panels_list_idx")
      .on(t.orgId, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'admin_panel'`),
    adminPanelListStatus: index("documents_platform_admin_panels_status_list_idx")
      .on(t.orgId, t.status, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'admin_panel'`),
    adminRouteListUpdated: index("documents_platform_admin_routes_list_idx")
      .on(t.orgId, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'admin_route'`),
    adminRouteListStatus: index("documents_platform_admin_routes_status_list_idx")
      .on(t.orgId, t.status, t.updated_at.desc(), t.id.desc())
      .where(sql`${t.type} = 'admin_route'`),
    adminPanelPublished: index("documents_platform_admin_panels_published_idx")
      .on(t.orgId)
      .where(sql`${t.type} = 'admin_panel' AND ${t.status} = 'published'`),
    adminRoutePublished: index("documents_platform_admin_routes_published_idx")
      .on(t.orgId)
      .where(sql`${t.type} = 'admin_route' AND ${t.status} = 'published'`),
    /**
     * One active admin route per path and surface family. A `both` route occupies both families.
     * Archived rows free their path. The two expression indexes make the duplicate rule hold under
     * concurrent writers; the service also checks for a clear 409 before hitting the index.
     */
    adminRoutePlatformPathUnique: uniqueIndex("documents_admin_route_platform_path_unique")
      .on(t.orgId, sql`(${t.data}->>'path')`)
      .where(
        sql`${t.type} = 'admin_route' AND ${t.status} <> 'archived' AND (${t.data}->>'surface') IN ('platform','both')`,
      ),
    adminRouteTenantPathUnique: uniqueIndex("documents_admin_route_tenant_path_unique")
      .on(t.orgId, sql`(${t.data}->>'path')`)
      .where(
        sql`${t.type} = 'admin_route' AND ${t.status} <> 'archived' AND (${t.data}->>'surface') IN ('tenant','both')`,
      ),
  }),
);

/**
 * The published projection of a localized content entry.
 *
 * One logical entry (`documents` row, which owns the editable draft) publishes as **slices**, never by flipping a
 * single row status: `scope = 'shared'` (locale `''`) holds the entry's non-localizable fields once, and each
 * `scope = 'locale'` row holds only that locale's localizable fields. Public reads compose the shared slice with the
 * requested locale slice and, for missing localizable fields, the published default-locale slice. The draft `data`
 * column is never read by a live public read, so saving a draft cannot change what visitors see.
 *
 * Rows are replaced in place inside the publish transaction (one language activates without touching any other
 * locale's values); `source_version` records which reviewed draft revision produced the slice and `published_at`
 * when it went live for that locale.
 */
export const documentPublications = pgTable(
  "document_publications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    /** `shared` (one per entry, locale `''`) or `locale` (localizable fields for `locale`). */
    scope: text("scope").notNull(),
    locale: text("locale").notNull().default(""),
    data: jsonb("data").notNull(),
    /** The draft revision the editor reviewed when this slice was published. */
    sourceVersion: integer("source_version").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    publishedBy: text("published_by"),
  },
  (t) => [
    uniqueIndex("document_publications_document_scope_locale_unique").on(
      t.documentId,
      t.scope,
      t.locale,
    ),
    index("document_publications_org_document_idx").on(t.orgId, t.documentId),
  ],
);

/**
 * The admin Content entries read model (L10, Content UX D5).
 *
 * One row per **live, schema-defined tenant content entry**; platform documents (`layout`, `route`,
 * `tenant_settings`, ...) and preview copies never get a row. `documents` stays the source of truth:
 * the adapter refreshes these fields in the same transaction as every content write, publication
 * status change, collection detach, content-type schema change and tenant-default-locale change.
 * The vector searches the editable draft (admin-only, tenant authorised), never a public projection.
 *
 * The stored vector uses the `simple` configuration because it has no stemming/stop-word assumptions
 * across the repository's multilingual draft fields; `label` gets a selective trigram index for
 * substring matches that full-text tokenisation cannot serve.
 */
export const contentAdminEntries = pgTable(
  "content_admin_entries",
  {
    documentId: uuid("document_id")
      .primaryKey()
      .references(() => documents.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull(),
    type: text("type").notNull(),
    status: documentStatus("status").notNull(),
    collectionId: uuid("collection_id"),
    /** Schema-derived display label at the tenant default locale, with the existing key fallback. */
    label: text("label").notNull(),
    /** Label + all schema-searchable text/rich-text values (all draft locales). */
    searchText: text("search_text").notNull(),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`to_tsvector('simple', search_text)`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    // Default and filter+updated paths. Each index orders `id` with the same direction as the
    // timestamp, so PostgreSQL can serve both DESC and its reverse ASC scan without a sort.
    index("content_admin_entries_org_updated_idx").on(
      t.orgId,
      t.updatedAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_type_updated_idx").on(
      t.orgId,
      t.type,
      t.updatedAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_status_updated_idx").on(
      t.orgId,
      t.status,
      t.updatedAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_collection_updated_idx").on(
      t.orgId,
      t.collectionId,
      t.updatedAt.desc(),
      t.documentId.desc(),
    ),
    // Created-at sorts.
    index("content_admin_entries_org_created_idx").on(
      t.orgId,
      t.createdAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_type_created_idx").on(
      t.orgId,
      t.type,
      t.createdAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_status_created_idx").on(
      t.orgId,
      t.status,
      t.createdAt.desc(),
      t.documentId.desc(),
    ),
    index("content_admin_entries_org_collection_created_idx").on(
      t.orgId,
      t.collectionId,
      t.createdAt.desc(),
      t.documentId.desc(),
    ),
    // Content type A-Z / Z-A (and a type filter followed by the id tie-breaker).
    index("content_admin_entries_org_type_sort_idx").on(t.orgId, t.type, t.documentId),
    // Name/label A-Z / Z-A, with the unique id tie-breaker matching the keyset comparison.
    index("content_admin_entries_org_label_idx").on(t.orgId, t.label, t.documentId),
    index("content_admin_entries_org_type_label_idx").on(t.orgId, t.type, t.label, t.documentId),
    index("content_admin_entries_org_status_label_idx").on(
      t.orgId,
      t.status,
      t.label,
      t.documentId,
    ),
    index("content_admin_entries_search_vector_gin").using("gin", t.searchVector),
    index("content_admin_entries_label_trgm").using("gin", t.label.op("gin_trgm_ops")),
  ],
);

// Per-type schema registry. Defining a content type = inserting one row here. The
// schema describes the type's fields (type, isLocalizable, constraints, permissions);
// documents of that type carry matching `data`. No ALTER TABLE to add a type or a
// field — just insert/update a row.
export const contentCollections = pgTable(
  "content_collections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    /** Phase F2: nested folders. Null = top-level folder. */
    parentId: uuid("parent_id"),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueSlug: uniqueIndex("content_collections_org_slug").on(t.orgId, t.slug),
    /**
     * Access-summary/catalog keyset: `(org_id, slug COLLATE "C", id)`. The C collation matches the
     * auth scope's byte-order comparator and the `listCollectionsPage` ORDER BY / keyset predicate.
     */
    scopeSlugId: index("content_collections_org_slug_c_id_idx").on(
      t.orgId,
      sql`${t.slug} COLLATE "C"`,
      t.id,
    ),
  }),
);

export const contentTeams = pgTable(
  "content_teams",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueSlug: uniqueIndex("content_teams_org_slug").on(t.orgId, t.slug),
    /**
     * Catalog keyset: `(org_id, slug COLLATE "C")`, matching `listTeamsPage`'s ORDER BY and bound.
     */
    scopeSlug: index("content_teams_org_slug_c_idx").on(t.orgId, sql`${t.slug} COLLATE "C"`),
  }),
);

export const documentTypes = pgTable(
  "document_types",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    name: text("name").notNull(),
    schema: jsonb("schema").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueTypeName: uniqueIndex("document_types_tenant_name").on(t.orgId, t.name),
  }),
);

/** Append-only audit log for content/layout document writes (A′.8, E3-pre). */
export const documentOps = pgTable(
  "document_ops",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    documentId: uuid("document_id").notNull(),
    serverVersion: bigint("server_version", { mode: "number" }).notNull(),
    operation: text("operation").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    onBehalfOf: text("on_behalf_of"),
    taskId: uuid("task_id"),
    clientId: text("client_id"),
    clientSeq: bigint("client_seq", { mode: "number" }),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    /** Draft revision produced by a save, or the source revision a publish applied. */
    documentRevision: integer("document_revision"),
    sourceRevision: integer("source_revision"),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    documentIdx: index("document_ops_document").on(t.orgId, t.documentId),
    clientDedupIdx: uniqueIndex("document_ops_client_dedup").on(t.clientId, t.clientSeq),
    /**
     * `server_version` is computed as `max(server_version) + 1` per document, so two concurrent writers
     * can read the same maximum and both try to insert the same version. Without this constraint the
     * duplicate is accepted silently and the version history becomes ambiguous; with it the loser gets a
     * 23505 and `retryOnUniqueViolation` recomputes a fresh number.
     *
     * The client dedupe index above does not cover this: it keys on `(client_id, client_seq)`, which is
     * only present for client-originated ops.
     */
    serverVersionUnique: uniqueIndex("document_ops_server_version_unique").on(
      t.orgId,
      t.documentId,
      t.serverVersion,
    ),
  }),
);
