import {
  baseLocaleOf,
  DEFAULT_MISSING_LOCALE_POLICY,
  type MissingLocalePolicy,
} from "@noname/documents";
import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Database } from "../../../drizzle";
import { containsLikePattern, escapeLikeLiteral } from "../../../kernel/sql/like";
import { throwIfNotificationTemplateKeyConflict } from "../../../kernel/documents/notification-template-key";
import type {
  AssetListPageQuery,
  AssetListRow,
  ContentEntryListRow,
  ContentPublicationSlice,
  ContentPublicationWrite,
  ContentSnapshotDTO,
  ContentTypeDTO,
  ContentTypeSchema,
  DocumentDTO,
  DocumentEnvironment,
  DocumentLifecycleDTO,
  DocumentOpDTO,
  DocumentOpWrite,
  DocumentPageRow,
  DocumentStorage,
  DocumentVersionDTO,
  PublishedContentFilters,
  PublishedContentRecord,
  ResourceOwnerDTO,
  TenantSettingsDTO,
  TenantSettingsUpsert,
} from "../../../kernel/documents/ports";
import { parseDocumentRef } from "../../../kernel/documents/refs";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  StorageError,
} from "../../../kernel/errors/domain-error";
import { retryOnUniqueViolation } from "../../../kernel/errors/postgres-errors";
import { createPostgresOutboxStore } from "../../../kernel/outbox/adapters/postgres";
import type { PlatformAdminStore } from "../../platform-admin/ports";
import { SnapshotEvents } from "../events";
import {
  contentCollections,
  contentSnapshots,
  documentOps,
  documentPublications,
  documents,
  documentTypes,
  documentVersions,
} from "../schema";
import { composePublishedBlobs } from "../shared/content-publication";
import { DEFAULT_TENANT_AUTH, normalizeAuthConfig } from "../tenant/auth-config";
import { isAdminRegistryDocumentType } from "../validation/document-type-rules";
import {
  refreshContentAdminProjection,
  refreshContentAdminProjectionsForOrg,
  refreshContentAdminProjectionsForType,
} from "./content-admin";
import { type DocumentRow, mapDocumentRow } from "./document-row";
import { createPlatformAdminDocumentMethods } from "./platform-admin";

type DocumentTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The actor who published, when the announcement carries one (SRV-CX-03: the version records who, not only what). */
function publishedByActor(payload: unknown): string | null {
  const actorId = (payload as { actorId?: unknown } | undefined)?.actorId;
  return typeof actorId === "string" ? actorId : null;
}

function changesFromPayload(payload: Record<string, unknown> | null): Array<{
  field: string;
  before: unknown;
  after: unknown;
}> {
  if (!payload) return [];
  if (Array.isArray(payload.changes)) {
    return payload.changes.filter(
      (item): item is { field: string; before: unknown; after: unknown } =>
        !!item &&
        typeof item === "object" &&
        typeof (item as { field?: unknown }).field === "string",
    );
  }
  if (!Array.isArray(payload.patch)) return [];
  return payload.patch
    .filter(
      (item): item is { path: string; value?: unknown; op?: string } =>
        !!item && typeof item === "object" && typeof (item as { path?: unknown }).path === "string",
    )
    .map((item) => ({
      field: item.path.replace(/^\//, ""),
      before: null,
      after: item.op === "remove" ? null : (item.value ?? null),
    }));
}

async function appendDocumentOp(
  tx: DocumentTx,
  input: {
    orgId: string;
    documentId: string;
    op: DocumentOpWrite;
    documentRevision?: number | null;
    sourceRevision?: number | null;
  },
): Promise<void> {
  const { op } = input;
  if (op.clientId && op.clientSeq !== undefined) {
    const [existing] = await tx
      .select({ id: documentOps.id })
      .from(documentOps)
      .where(and(eq(documentOps.clientId, op.clientId), eq(documentOps.clientSeq, op.clientSeq)))
      .limit(1);
    if (existing) return;
  }
  const payloadJson = op.payload != null ? JSON.stringify(op.payload) : null;
  await tx.execute(sql`
    INSERT INTO document_ops (
      org_id, document_id, server_version, operation,
      actor_type, actor_id, on_behalf_of, task_id, client_id, client_seq,
      payload, document_revision, source_revision
    )
    VALUES (
      ${input.orgId},
      ${input.documentId},
      (
        SELECT coalesce(max(server_version), 0::bigint) + 1
        FROM document_ops
        WHERE org_id = ${input.orgId} AND document_id = ${input.documentId}
      ),
      ${op.operation},
      ${op.audit.actorType},
      ${op.audit.actorId},
      ${op.audit.onBehalfOf ?? null},
      ${op.audit.taskId ?? null},
      ${op.clientId ?? null},
      ${op.clientSeq ?? null},
      ${payloadJson}::jsonb,
      ${input.documentRevision ?? null},
      ${input.sourceRevision ?? null}
    )
  `);
}

/**
 * Project the stored per-agent policy onto what still belongs to `agent` mechanics: `actionsPerRun`.
 *
 * The old limit authority (`agentBudget`, `agentRuntimePolicy`, and the token/rate/model fields of
 * `agentPolicies`) was deleted with the LLM RFC; a stored dev document that still carries those keys
 * is ignored/reset on read (fixed target, no second source of truth). The row is jsonb, so this is
 * the validator between a hand-edited document and the action-ceiling resolver.
 */
export function readAgentPolicies(value: unknown): TenantSettingsDTO["agentPolicies"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result: NonNullable<TenantSettingsDTO["agentPolicies"]> = {};
  for (const [type, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const actionsPerRun = (raw as Record<string, unknown>).actionsPerRun;
    if (
      typeof actionsPerRun === "number" &&
      Number.isSafeInteger(actionsPerRun) &&
      actionsPerRun > 0
    ) {
      result[type] = { actionsPerRun };
    }
  }
  return result;
}

/** Defensive read of the targeted comms verification record (JSONB, hand-editable). */
export function readCommsVerification(value: unknown): TenantSettingsDTO["commsVerification"] {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.verifiedAt !== "string" ||
    (record.result !== "sent" && record.result !== "queued")
  ) {
    return null;
  }
  return {
    verifiedAt: record.verifiedAt,
    result: record.result,
    ...(typeof record.fingerprint === "string" ? { fingerprint: record.fingerprint } : {}),
  };
}

/**
 * Stored tenant settings documents written before the LLM RFC may still carry the removed
 * `integrations.llm` block. LLM provider/key settings are owned by the `llm` domain now, so the
 * legacy key is dropped on read and on merge instead of being exposed as a second authority.
 */
function settleIntegrations(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const { llm: _legacyLlm, ...rest } = value as Record<string, unknown>;
  return rest;
}

/**
 * The one merge rule for a tenant-settings write, extracted so it is testable without a database.
 *
 * `slug` renames have a **single writer** (the site-domain service): locale initial-set/repair claims
 * an absent slug through that same service, and every other writer omits it; an omitted field
 * preserves what is stored. Before that, `data.slug ?? null` let a branding write that had read the
 * document before a rename land `slug:old` after the rename and its purge — the old host resolved
 * again with no audit row and no cache invalidation.
 */
export function mergeTenantSettingsData(
  existingData: Record<string, unknown>,
  data: TenantSettingsUpsert,
): Record<string, unknown> {
  const existingKey =
    typeof existingData.publishableKey === "string" && existingData.publishableKey
      ? existingData.publishableKey
      : null;
  const existingSlug = typeof existingData.slug === "string" ? existingData.slug : null;
  return {
    // Omitted by every writer except the site-domain service → keep the stored slug.
    slug: data.slug === undefined ? existingSlug : data.slug,
    // Locale-owned fields are omitted by unrelated writers; the locale service is the only writer
    // that sends them, so a stale read cannot revert a concurrent locale edit. Neither is ever
    // invented here: an omitted locale/default stays absent (the read reports `[]` / `null`), so no
    // unrelated save can materialize an implicit `en-US`.
    locales: data.locales ?? (existingData.locales as string[] | undefined),
    defaultLocale: data.defaultLocale ?? (existingData.defaultLocale as string | undefined),
    // Omitted by unrelated writers; an explicit value (the locale settings form) wins.
    missingLocalePolicy:
      data.missingLocalePolicy ??
      (existingData.missingLocalePolicy as MissingLocalePolicy | undefined) ??
      DEFAULT_MISSING_LOCALE_POLICY,
    seo: data.seo ?? (existingData.seo as TenantSettingsDTO["seo"] | undefined) ?? {},
    // Verification has its own targeted writer; a comms/settings save omits it and must preserve it.
    commsVerification:
      data.commsVerification ??
      (existingData.commsVerification as TenantSettingsDTO["commsVerification"] | undefined) ??
      null,
    integrations: settleIntegrations(
      data.integrations ??
        (existingData.integrations as TenantSettingsDTO["integrations"] | undefined) ??
        {},
    ),
    auth: data.auth ??
      (existingData.auth as TenantSettingsDTO["auth"] | undefined) ?? { ...DEFAULT_TENANT_AUTH },
    branding: data.branding ?? existingData.branding ?? {},
    // Omitted preserves the stored per-agent action ceilings (F4 D5): an unrelated settings write
    // must not delete a tenant's overrides. Stored in this document's jsonb — no migration.
    agentPolicies: data.agentPolicies ?? existingData.agentPolicies ?? null,
    // Same preserve rule as the key: an unrelated writer (auth, branding, integrations) that
    // omits `extensions` must not silently disable the tenant's extensions.
    extensions: data.extensions ?? existingData.extensions ?? [],
    // Omitted key preserves the stored one — unrelated writers (auth,
    // integrations) must never rotate or wipe it by accident.
    publishableKey: data.publishableKey ?? existingKey,
  };
}

export type DocumentStorageWithListQueries = DocumentStorage &
  Pick<
    PlatformAdminStore,
    | "listPlatformAdminRows"
    | "listOpenPlatformAdminRoutes"
    | "listPublishedPlatformAdminRows"
    | "getLatestPlatformAdminSnapshot"
    | "listLatestPlatformAdminSnapshots"
    | "listPlatformAdminVersions"
    | "withPlatformAdminTransaction"
  > & {
    listFormRows(
      orgId: string,
      page: { limit: number; position: readonly [string, string] | null },
    ): Promise<Array<DocumentDTO & { cursorUpdatedAt: string }>>;
    /**
     * Workflow token management list: `workflow_token` rows ordered by the record's displayed
     * `createdAt` DESC and token id (`key`) DESC, with a self-contained keyset cursor.
     */
    listWorkflowTokenRows(
      orgId: string,
      page: { limit: number; position: readonly [string, string] | null },
    ): Promise<Array<DocumentDTO & { cursorCreatedAt: string }>>;
  };

export function createPostgresDocumentStorage(db: Database): DocumentStorageWithListQueries {
  return {
    // ---- content type schema registry ----
    async createContentType(orgId, name, schema) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .insert(documentTypes)
          .values({ orgId, name, schema: schema as unknown as Record<string, unknown> })
          .onConflictDoUpdate({
            target: [documentTypes.orgId, documentTypes.name],
            set: {
              schema: schema as unknown as Record<string, unknown>,
              updated_at: new Date(),
            },
          })
          .returning();
        if (!row) throw new StorageError("Failed to create content type");
        // A schema change moves the title/search-field derivation: refresh existing rows in the
        // same transaction so labels and the stored vector never describe the old schema.
        await refreshContentAdminProjectionsForType(tx, orgId, name);
        return mapContentType(row);
      });
    },
    async findContentTypes(orgId, page) {
      const conditions = [eq(documentTypes.orgId, orgId)];
      if (page.position) {
        conditions.push(
          sql`(${documentTypes.name}, ${documentTypes.id}) > (${page.position[0]}::text, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(documentTypes)
        .where(and(...conditions))
        .orderBy(asc(documentTypes.name), asc(documentTypes.id))
        .limit(page.limit + 1);
      return rows.map(mapContentType);
    },
    async findContentTypeByName(orgId, name) {
      const [row] = await db
        .select()
        .from(documentTypes)
        .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.name, name)));
      return row ? mapContentType(row) : null;
    },
    async updateContentType(orgId, name, schema) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(documentTypes)
          .set({ schema: schema as unknown as Record<string, unknown>, updated_at: new Date() })
          .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.name, name)))
          .returning();
        if (!row) throw new NotFoundError("Content type", name);
        await refreshContentAdminProjectionsForType(tx, orgId, name);
        return mapContentType(row);
      });
    },

    // ---- tenant settings ----
    async getTenantSettings(orgId) {
      const row = await findRow(db, orgId, "tenant_settings", "default");
      return row ? toTenantSettings(row) : null;
    },
    async findOrgIdByStoreSlug(slug) {
      const [row] = await db
        .select({ orgId: documents.orgId })
        .from(documents)
        .where(
          and(
            eq(documents.type, "tenant_settings"),
            eq(documents.key, "default"),
            sql`${documents.data}->>'slug' = ${slug}`,
          ),
        )
        .limit(1);
      return row?.orgId ?? null;
    },
    async findOrgIdByOAuthConnectionId(connectionId) {
      const trimmed = connectionId.trim();
      if (!trimmed) return null;

      const [row] = await db
        .select({ orgId: documents.orgId })
        .from(documents)
        .where(
          and(
            eq(documents.type, "tenant_settings"),
            eq(documents.key, "default"),
            sql`(
              jsonb_path_exists(
                ${documents.data},
                '$.integrations.nango.*.connectionId ? (@ == $cid)',
                jsonb_build_object('cid', ${trimmed}::text)
              )
              OR ${documents.data}->'integrations'->'stripe'->>'connectionId' = ${trimmed}
              OR ${documents.data}->'integrations'->'googleMail'->>'connectionId' = ${trimmed}
            )`,
          ),
        )
        .limit(1);
      return row?.orgId ?? null;
    },
    async upsertTenantSettings(orgId, data, audit) {
      const write = async (executor: DbOrTx) => {
        const existing = await findRow(executor, orgId, "tenant_settings", "default");
        const existingData = (existing?.data ?? {}) as Record<string, unknown>;
        const merged = mergeTenantSettingsData(existingData, data);
        if (existing) {
          const [row] = await executor
            .update(documents)
            .set({ data: merged, updated_at: new Date() })
            .where(eq(documents.id, existing.id))
            .returning();
          if (!row) throw new StorageError("Failed to update tenant settings");
          // Labels are rendered at the tenant default locale. A default-locale change must rebuild
          // every entry's label in the same transaction; unrelated settings writes do no work.
          if (
            existingData.defaultLocale !== merged.defaultLocale &&
            merged.defaultLocale !== undefined
          ) {
            await refreshContentAdminProjectionsForOrg(executor, orgId);
          }
          return toTenantSettings(row);
        }
        const [row] = await executor
          .insert(documents)
          .values({
            orgId,
            type: "tenant_settings",
            key: "default",
            data: merged,
            status: "draft",
          })
          .returning();
        if (!row) throw new StorageError("Failed to create tenant settings");
        await refreshContentAdminProjectionsForOrg(executor, orgId);
        return toTenantSettings(row);
      };

      if (!audit) return write(db);
      // The settings row and its audit outbox row commit together; a rejected audit callback rolls the policy back.
      return db.transaction(async (tx) => {
        const saved = await write(tx);
        await audit(tx);
        return saved;
      });
    },

    // ---- generic documents ----
    async createDocument(input, announce, op) {
      const segment = input.segment || "default";
      const environment = input.environment ?? "live";
      // One transaction: the insert and its announcement commit together (SRV-C-03).
      const write = db.transaction(async (tx) => {
        const latest = await latestVersion(
          tx,
          input.orgId,
          input.type,
          input.key,
          segment,
          environment,
        );
        const version = latest ? latest + 1 : 1;
        const [row] = await tx
          .insert(documents)
          .values({
            orgId: input.orgId,
            type: input.type,
            key: input.key,
            segment,
            environment,
            version,
            status: input.status || "draft",
            baseVersion: input.baseVersion ?? null,
            data: input.data,
            meta: input.meta ?? {},
            collectionId: input.collectionId ?? null,
          })
          .returning();
        if (!row) throw new StorageError("Failed to create document");
        // Admin Content read-model maintenance commits with the draft row: no queue lag and no
        // second source of truth. Non-content / preview rows are ignored by the helper.
        await refreshContentAdminProjection(tx, input.orgId, row.id);

        if (op) {
          await appendDocumentOp(tx, {
            orgId: input.orgId,
            documentId: row.id,
            op,
            documentRevision: row.revision,
            sourceRevision: null,
          });
        }

        if (announce) {
          // The builder receives the inserted row: the payload needs its id, which does not exist until now.
          const announcement = announce(mapDocument(row));
          await createPostgresOutboxStore(db).enqueue(tx, {
            orgId: input.orgId,
            topic: announcement.topic,
            payload: announcement.payload,
          });
        }

        return mapDocument(row);
      });
      return write.catch((cause): never =>
        throwIfNotificationTemplateKeyConflict(cause, input.orgId, { type: input.type }),
      );
    },
    async listDocuments(orgId, filters = {}) {
      const conditions = [eq(documents.orgId, orgId)];
      if (filters.type) conditions.push(eq(documents.type, filters.type));
      if (filters.segment) conditions.push(eq(documents.segment, filters.segment));
      if (filters.environment) conditions.push(eq(documents.environment, filters.environment));
      if (filters.status) conditions.push(eq(documents.status, filters.status));
      if (filters.key) conditions.push(eq(documents.key, filters.key));
      if (filters.collectionId) {
        conditions.push(eq(documents.collectionId, filters.collectionId));
      }
      const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
      const offset = Math.max(filters.offset ?? 0, 0);
      const rows = await db
        .select()
        .from(documents)
        .where(and(...conditions))
        .limit(limit)
        .offset(offset);
      return rows.map(mapDocument);
    },
    /**
     * Per-type content-entry page: live rows in `created_at DESC, id ASC` order — the exact
     * `documents_org_type_created_id_idx` order. The microsecond key is selected as text so the
     * cursor is self-contained even though `DocumentDTO.createdAt` keeps milliseconds only.
     */
    async listContentEntryRows(orgId, type, page): Promise<ContentEntryListRow[]> {
      const conditions: SQL[] = [
        eq(documents.orgId, orgId),
        eq(documents.type, type),
        eq(documents.environment, "live"),
      ];
      if (page.filter) {
        // Bound parameters: the field name never becomes SQL text, and the predicate is scoped by
        // the org + type conditions above.
        conditions.push(sql`${documents.data} ->> ${page.filter.field} = ${page.filter.value}`);
      }
      if (page.position) {
        const boundary = sql`(timestamptz 'epoch' + (${page.position[0]}::bigint * interval '1 microsecond'))`;
        // Mixed order: created_at DESC, id ASC. The equivalent row comparison is:
        // created_at < boundary OR (created_at = boundary AND id > boundary id).
        conditions.push(
          sql`(${documents.created_at} < ${boundary} OR (${documents.created_at} = ${boundary} AND ${documents.id} > ${page.position[1]}::uuid))`,
        );
      }
      const cursorCreatedAt = sql<string>`((extract(epoch from ${documents.created_at}) * 1000000)::bigint)::text`;
      const rows = await db
        .select({ ...getTableColumns(documents), cursorCreatedAt })
        .from(documents)
        .where(and(...conditions))
        .orderBy(desc(documents.created_at), asc(documents.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt: cursor, ...row }) => ({
        ...mapDocument(row),
        cursorCreatedAt: cursor,
      }));
    },
    /**
     * Paged admin forms list: archived forms excluded, ordered `updated_at DESC, id DESC`, keyset position
     * `(updated_at, id) < (exact microsecond literal, uuid)`. The exact literal is returned on each row so the
     * service's cursor is self-contained even though the DTO Date keeps only milliseconds.
     */
    async listFormRows(
      orgId: string,
      page: { limit: number; position: readonly [string, string] | null },
    ) {
      const clauses = [
        eq(documents.orgId, orgId),
        eq(documents.type, "form"),
        ne(documents.status, "archived"),
      ];
      if (page.position) {
        clauses.push(
          sql`(${documents.updated_at}, ${documents.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(documents),
          cursorUpdatedAt: sql<string>`to_char(${documents.updated_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(documents)
        .where(and(...clauses))
        .orderBy(desc(documents.updated_at), desc(documents.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorUpdatedAt, ...row }) => ({
        ...mapDocument(row),
        cursorUpdatedAt,
      }));
    },
    async listWorkflowTokenRows(
      orgId: string,
      page: { limit: number; position: readonly [string, string] | null },
    ) {
      const createdAt = sql<string>`(${documents.data}->>'createdAt')`;
      const clauses = [
        eq(documents.orgId, orgId),
        eq(documents.type, "workflow_token"),
        sql`${createdAt} IS NOT NULL`,
      ];
      if (page.position) {
        clauses.push(
          sql`(${createdAt}, ${documents.key}) < (${page.position[0]}::text, ${page.position[1]}::text)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(documents),
          cursorCreatedAt: createdAt,
        })
        .from(documents)
        .where(and(...clauses))
        .orderBy(sql`${createdAt} DESC NULLS LAST`, desc(documents.key))
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }) => ({
        ...mapDocument(row),
        cursorCreatedAt,
      }));
    },
    /**
     * Paged Layouts admin list: ordered template name ASC, id ASC with a matching keyset
     * predicate. The partial `documents_layouts_admin_*` indexes in the migration carry the
     * filter/order combinations the admin list offers.
     */
    async listLayoutRows(orgId, filters, page) {
      const conditions = [eq(documents.orgId, orgId), eq(documents.type, "layout")];
      if (filters.templateName) conditions.push(eq(documents.key, filters.templateName));
      if (filters.segment) conditions.push(eq(documents.segment, filters.segment));
      if (filters.status) conditions.push(eq(documents.status, filters.status));
      if (filters.q) {
        const pattern = containsLikePattern(filters.q);
        conditions.push(
          sql`(${documents.key} ILIKE ${pattern} ESCAPE '\\' OR coalesce(${documents.data}->>'contentRef', '') ILIKE ${pattern} ESCAPE '\\')`,
        );
      }
      if (page.position) {
        const [templateName, id] = page.position;
        conditions.push(
          sql`(${documents.key}, ${documents.id}) > (${templateName}::text, ${id}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(documents)
        .where(and(...conditions))
        .orderBy(asc(documents.key), asc(documents.id))
        .limit(page.limit + 1);
      return rows.map(mapDocument);
    },
    async countDocuments(orgId, filters = {}) {
      const conditions = [eq(documents.orgId, orgId)];
      if (filters.type) conditions.push(eq(documents.type, filters.type));
      if (filters.segment) conditions.push(eq(documents.segment, filters.segment));
      if (filters.environment) conditions.push(eq(documents.environment, filters.environment));
      if (filters.status) conditions.push(eq(documents.status, filters.status));
      if (filters.key) conditions.push(eq(documents.key, filters.key));
      if (filters.collectionId) {
        conditions.push(eq(documents.collectionId, filters.collectionId));
      }
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(documents)
        .where(and(...conditions));
      return row?.count ?? 0;
    },
    async listPublishedContent(filters: PublishedContentFilters) {
      // The public read composes the published slices only; `documents.data` is the mutable draft
      // and is never selected here. `documents.status` is the entry-level summary flipped in the
      // same transaction as the first publish, and the joined slices are the actual live values.
      const sharedSlice = alias(documentPublications, "shared_slice");
      const localeSlice = alias(documentPublications, "locale_slice");
      const baseSlice = alias(documentPublications, "base_slice");
      const defaultSlice = alias(documentPublications, "default_slice");
      const baseLocale = baseLocaleOf(filters.locale);
      const conditions = [
        eq(documents.orgId, filters.orgId),
        eq(documents.type, filters.type),
        eq(documents.status, "published"),
        // The public read path is live-only: a preview snapshot must never leak to a storefront.
        eq(documents.environment, "live"),
      ];
      // An entry published only in some other locale must not be served here with its required
      // localized fields missing: it needs a slice for the requested locale, its same-language
      // parent, or the tenant default.
      conditions.push(
        or(isNotNull(localeSlice.id), isNotNull(baseSlice.id), isNotNull(defaultSlice.id)) ??
          sql`false`,
      );
      if (filters.collectionId) {
        conditions.push(eq(documents.collectionId, filters.collectionId));
      }
      const query = filters.query?.trim();
      if (query) {
        const pattern = containsLikePattern(query);
        const searchPredicates = filters.searchFields.map((field) =>
          field.isLocalizable
            ? sql`(coalesce(${localeSlice.data} ->> ${field.key}, ${baseSlice.data} ->> ${field.key}, ${defaultSlice.data} ->> ${field.key})) ILIKE ${pattern} ESCAPE '\\'`
            : sql`(${sharedSlice.data} ->> ${field.key}) ILIKE ${pattern} ESCAPE '\\'`,
        );
        conditions.push(or(...searchPredicates) ?? sql`false`);
      }
      if (filters.cursor) {
        // Self-contained keyset over the deterministic `created_at DESC, id ASC` order.
        conditions.push(
          sql`(${documents.created_at} < ${filters.cursor.createdAt}::timestamp OR (${documents.created_at} = ${filters.cursor.createdAt}::timestamp AND ${documents.id} > ${filters.cursor.id}::uuid))`,
        );
      }
      const limit = Math.min(Math.max(filters.limit, 1), 101);
      const rows = await db
        .select({
          id: documents.id,
          shared: sharedSlice.data,
          locale: localeSlice.data,
          base: baseSlice.data,
          fallback: defaultSlice.data,
          cursorCreatedAt: sql<string>`to_char(${documents.created_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(documents)
        .leftJoin(
          sharedSlice,
          and(
            eq(sharedSlice.documentId, documents.id),
            eq(sharedSlice.orgId, filters.orgId),
            eq(sharedSlice.scope, "shared"),
          ),
        )
        .leftJoin(
          localeSlice,
          and(
            eq(localeSlice.documentId, documents.id),
            eq(localeSlice.orgId, filters.orgId),
            eq(localeSlice.scope, "locale"),
            eq(localeSlice.locale, filters.locale),
          ),
        )
        .leftJoin(
          defaultSlice,
          and(
            eq(defaultSlice.documentId, documents.id),
            eq(defaultSlice.orgId, filters.orgId),
            eq(defaultSlice.scope, "locale"),
            eq(defaultSlice.locale, filters.defaultLocale),
          ),
        )
        .leftJoin(
          baseSlice,
          and(
            eq(baseSlice.documentId, documents.id),
            eq(baseSlice.orgId, filters.orgId),
            eq(baseSlice.scope, "locale"),
            eq(baseSlice.locale, baseLocale ?? ""),
          ),
        )
        .where(and(...conditions))
        .orderBy(desc(documents.created_at), asc(documents.id))
        .limit(limit);
      return rows.map((row): PublishedContentRecord => ({
        id: row.id,
        cursorCreatedAt: row.cursorCreatedAt,
        data: composePublishedBlobs(filters.fields, {
          shared: (row.shared ?? null) as Record<string, unknown> | null,
          locale: (row.locale ?? null) as Record<string, unknown> | null,
          parent: (row.base ?? null) as Record<string, unknown> | null,
          fallback: (row.fallback ?? null) as Record<string, unknown> | null,
        }),
      }));
    },
    async listContentPublications(orgId, documentIds) {
      if (documentIds.length === 0) return [];
      const rows = await db
        .select()
        .from(documentPublications)
        .where(
          and(
            eq(documentPublications.orgId, orgId),
            inArray(documentPublications.documentId, documentIds),
          ),
        );
      return rows.map(mapPublication);
    },
    async countPublishedContentByLocale(orgId, locale) {
      const [row] = await db
        .select({
          count: sql<number>`count(distinct ${documentPublications.documentId})::int`,
        })
        .from(documentPublications)
        .innerJoin(
          documents,
          and(
            eq(documents.id, documentPublications.documentId),
            eq(documents.orgId, documentPublications.orgId),
          ),
        )
        .where(
          and(
            eq(documentPublications.orgId, orgId),
            eq(documentPublications.scope, "locale"),
            eq(documentPublications.locale, locale),
            eq(documents.environment, "live"),
            eq(documents.status, "published"),
          ),
        );
      return row?.count ?? 0;
    },
    async publishContentLocales(input: ContentPublicationWrite) {
      const write = db.transaction(async (tx) => {
        const now = input.now ?? new Date();
        // Conditional update: the revision predicate makes a stale publish a no-op and the row lock
        // serializes concurrent publishes/saves of this entry for the rest of the transaction.
        const [row] = await tx
          .update(documents)
          .set({ status: "published", updated_at: now })
          .where(
            and(
              eq(documents.orgId, input.orgId),
              eq(documents.id, input.documentId),
              eq(documents.type, input.documentType),
              eq(documents.environment, "live"),
              eq(documents.revision, input.expectedRevision),
            ),
          )
          .returning();
        if (!row) {
          // Tell a stale editor to reload; a missing row is still a 404.
          const [current] = await tx
            .select({ id: documents.id, revision: documents.revision })
            .from(documents)
            .where(
              and(
                eq(documents.orgId, input.orgId),
                eq(documents.id, input.documentId),
                eq(documents.type, input.documentType),
              ),
            )
            .limit(1);
          if (!current) throw new NotFoundError("Document", input.documentId);
          throw new ConflictError(
            "The content entry changed since it was loaded — reload before publishing",
            {
              documentId: input.documentId,
              expectedRevision: input.expectedRevision,
              currentRevision: current.revision,
            },
          );
        }

        const slices: ContentPublicationSlice[] = [
          await upsertPublication(tx, input, "shared", "", input.shared, now),
        ];
        for (const locale of input.locales) {
          slices.push(
            await upsertPublication(tx, input, "locale", locale.locale, locale.data, now),
          );
        }
        // Publication changes the entry's row status / updated timestamp. The admin search text and
        // label stay derived from the editable draft (`documents.data`), never from these slices;
        // refreshing here only keeps the slim grid fields truthful after a publish.
        await refreshContentAdminProjection(tx, input.orgId, input.documentId);
        if (input.op) {
          await appendDocumentOp(tx, {
            orgId: input.orgId,
            documentId: input.documentId,
            op: input.op,
            documentRevision: null,
            sourceRevision: input.expectedRevision,
          });
        }
        return { slices, revision: row.revision, status: row.status };
      });
      return write.catch((cause): never =>
        throwIfNotificationTemplateKeyConflict(cause, input.orgId, {
          documentId: input.documentId,
          type: input.documentType,
          operation: "publish",
        }),
      );
    },
    // ---- preview changesets (PREVIEW-IMPLEMENTATION-PLAN P0) ----
    async createSnapshot(orgId, label, createdBy) {
      const [row] = await db
        .insert(contentSnapshots)
        .values({ orgId, label, createdBy })
        .returning();
      if (!row) throw new StorageError("Failed to create snapshot");
      return mapSnapshot(row);
    },
    async getSnapshot(orgId, id) {
      const [row] = await db
        .select()
        .from(contentSnapshots)
        .where(and(eq(contentSnapshots.orgId, orgId), eq(contentSnapshots.id, id)))
        .limit(1);
      return row ? mapSnapshot(row) : null;
    },
    async listSnapshots(orgId, page) {
      const conditions = [eq(contentSnapshots.orgId, orgId)];
      if (page.cursor) {
        conditions.push(
          sql`(${contentSnapshots.createdAt}, ${contentSnapshots.id}) < (${page.cursor.createdAt}::timestamptz, ${page.cursor.id}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(contentSnapshots),
          cursorCreatedAt: sql<string>`to_char(${contentSnapshots.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(contentSnapshots)
        .where(and(...conditions))
        .orderBy(desc(contentSnapshots.createdAt), desc(contentSnapshots.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }) => ({
        ...mapSnapshot(row),
        cursorCreatedAt,
      }));
    },
    async publishToPreview(orgId, snapshotId, documentIds) {
      if (documentIds.length === 0) {
        throw new StorageError("A snapshot needs at least one document");
      }
      if (documentIds.length > 200) {
        throw new StorageError("A snapshot may publish at most 200 documents");
      }
      return db.transaction(async (tx) => {
        const [snapshot] = await tx
          .select()
          .from(contentSnapshots)
          .where(and(eq(contentSnapshots.orgId, orgId), eq(contentSnapshots.id, snapshotId)))
          .limit(1);
        if (snapshot?.state !== "open") {
          throw new StorageError("Snapshot is not open");
        }

        let published = 0;
        for (const documentId of documentIds) {
          const [source] = await tx
            .select()
            .from(documents)
            .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)))
            .limit(1);
          if (!source) throw new NotFoundError("Document", documentId);
          if (isAdminRegistryDocumentType(source.type)) {
            throw new DomainError(
              "Reserved platform-admin documents cannot be published into a preview snapshot.",
              "ADMIN_REGISTRY_RESERVED",
              409,
              { documentId },
            );
          }

          // One row per (org, type, key, segment, environment): a preview publish upserts that row,
          // it does not add a version. The draft row (live environment) is never touched.
          const [existing] = await tx
            .select({ id: documents.id, version: documents.version })
            .from(documents)
            .where(
              and(
                eq(documents.orgId, orgId),
                eq(documents.type, source.type),
                eq(documents.key, source.key),
                eq(documents.segment, source.segment),
                eq(documents.environment, "preview"),
              ),
            )
            .limit(1);

          if (existing) {
            await tx
              .update(documents)
              .set({
                data: source.data,
                meta: source.meta,
                collectionId: source.collectionId,
                baseVersion: source.baseVersion ?? null,
                snapshotId,
                status: "published",
                updated_at: new Date(),
              })
              .where(eq(documents.id, existing.id));
          } else {
            await tx.insert(documents).values({
              orgId,
              type: source.type,
              key: source.key,
              segment: source.segment,
              environment: "preview",
              snapshotId,
              version: 1,
              status: "published",
              baseVersion: source.baseVersion ?? null,
              data: source.data,
              meta: source.meta,
              collectionId: source.collectionId,
            });
          }
          published += 1;
        }
        // The event commits with the state change (SRV-C-03): a crash after this point cannot lose the announcement, and the relay publishes what is owed.
        await createPostgresOutboxStore(db).enqueue(tx, {
          orgId,
          topic: SnapshotEvents.PUBLISHED,
          payload: { orgId, snapshotId, documentIds },
        });

        return { published };
      });
    },
    async promoteSnapshot(orgId, snapshotId) {
      const write = db.transaction(async (tx) => {
        const [snapshot] = await tx
          .select()
          .from(contentSnapshots)
          .where(and(eq(contentSnapshots.orgId, orgId), eq(contentSnapshots.id, snapshotId)))
          .limit(1);
        if (snapshot?.state !== "open") {
          throw new StorageError("Snapshot is not open");
        }

        const rows = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, orgId),
              eq(documents.snapshotId, snapshotId),
              eq(documents.environment, "preview"),
            ),
          );
        if (rows.length === 0) throw new StorageError("Snapshot has no documents");
        const reserved = rows.find((row) => isAdminRegistryDocumentType(row.type));
        if (reserved) {
          throw new DomainError(
            "Reserved platform-admin documents cannot be promoted from a preview snapshot.",
            "ADMIN_REGISTRY_RESERVED",
            409,
            { documentId: reserved.id },
          );
        }

        let promoted = 0;
        for (const row of rows) {
          // Same invariant as above: one row per (org, type, key, segment, environment). Promote
          // overwrites the live row (or creates it), so the draft and the published state cannot
          // collide on the unique key.
          const [existing] = await tx
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.orgId, orgId),
                eq(documents.type, row.type),
                eq(documents.key, row.key),
                eq(documents.segment, row.segment),
                eq(documents.environment, "live"),
              ),
            )
            .limit(1);

          if (existing) {
            await tx
              .update(documents)
              .set({
                data: row.data,
                meta: row.meta,
                collectionId: row.collectionId,
                baseVersion: row.baseVersion ?? null,
                snapshotId: null,
                status: "published",
                updated_at: new Date(),
              })
              .where(eq(documents.id, existing.id));
            await refreshContentAdminProjection(tx, orgId, existing.id);
          } else {
            const [inserted] = await tx
              .insert(documents)
              .values({
                orgId,
                type: row.type,
                key: row.key,
                segment: row.segment,
                environment: "live",
                snapshotId: null,
                version: 1,
                status: "published",
                baseVersion: row.baseVersion ?? null,
                data: row.data,
                meta: row.meta,
                collectionId: row.collectionId,
              })
              .returning({ id: documents.id });
            if (!inserted) throw new StorageError("Failed to promote preview document");
            await refreshContentAdminProjection(tx, orgId, inserted.id);
          }
          promoted += 1;
        }

        await tx
          .update(contentSnapshots)
          .set({ state: "promoted", promotedAt: new Date() })
          .where(and(eq(contentSnapshots.orgId, orgId), eq(contentSnapshots.id, snapshotId)));
        return { promoted };
      });
      return write.catch((cause): never =>
        throwIfNotificationTemplateKeyConflict(cause, orgId, {
          snapshotId,
          operation: "promote",
        }),
      );
    },

    async findDocument(orgId, type, key, segment, environment = "live") {
      const conditions = [
        eq(documents.orgId, orgId),
        eq(documents.type, type),
        eq(documents.key, key),
        eq(documents.environment, environment),
      ];
      if (segment) conditions.push(eq(documents.segment, segment));
      const [row] = await db
        .select()
        .from(documents)
        .where(and(...conditions));
      return row ? mapDocument(row) : null;
    },
    /**
     * Storefront hot path: one published live route for `(org, environment, path, locale)`.
     *
     * The query is the shape `documents_route_path_unique` indexes; it never lists documents and filters in memory.
     * `path` and `locale` are the canonical values written by the route service.
     */
    async findPublishedRouteByPath(orgId, path, locale, environment = "live") {
      const [row] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.type, "route"),
            eq(documents.environment, environment),
            eq(documents.status, "published"),
            sql`${documents.data}->>'path' = ${path}`,
            sql`${documents.data}->>'locale' = ${locale}`,
          ),
        )
        .limit(1);
      return row ? mapDocument(row) : null;
    },
    /**
     * Paged Routes admin list: ordered updated_at DESC, id DESC with a matching keyset
     * predicate. The partial `documents_routes_admin_*` indexes carry the supported order and
     * status/layout filters. `q` is a bounded ILIKE search over path/layout/content.
     */
    async listRouteRows(orgId, filter, page) {
      const conditions = [eq(documents.orgId, orgId), eq(documents.type, "route")];
      if (filter.status) conditions.push(eq(documents.status, filter.status));
      if (filter.layoutRef) {
        conditions.push(sql`${documents.data}->>'layoutRef' = ${filter.layoutRef}`);
      }
      if (filter.locale) {
        conditions.push(sql`${documents.data}->>'locale' = ${filter.locale}`);
      }
      if (filter.q) {
        const pattern = containsLikePattern(filter.q);
        conditions.push(
          sql`(${documents.data}->>'path' ILIKE ${pattern} ESCAPE '\\' OR ${documents.data}->>'layoutRef' ILIKE ${pattern} ESCAPE '\\' OR coalesce(${documents.data}->>'contentRef', '') ILIKE ${pattern} ESCAPE '\\')`,
        );
      }
      if (page.position) {
        const [boundary, id] = page.position;
        // Microseconds survive as decimal text; reconstruct the boundary without reading the
        // (possibly deleted or moved) boundary row.
        const boundaryTimestamp = sql`(timestamptz 'epoch' + (${boundary}::bigint * interval '1 microsecond'))`;
        conditions.push(
          sql`(${documents.updated_at}, ${documents.id}) < (${boundaryTimestamp}, ${id}::uuid)`,
        );
      }
      const rows = await db
        .select({
          document: documents,
          cursorUpdatedAt: sql<string>`((extract(epoch from ${documents.updated_at}) * 1000000)::bigint)::text`,
        })
        .from(documents)
        .where(and(...conditions))
        .orderBy(desc(documents.updated_at), desc(documents.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({
        ...mapDocument(row.document),
        cursorUpdatedAt: row.cursorUpdatedAt,
      }));
    },
    async findDocumentById(orgId, id) {
      const [row] = await db
        .select()
        .from(documents)
        .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
      return row ? mapDocument(row) : null;
    },
    async findDocumentsByIds(orgId, ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select()
        .from(documents)
        .where(and(eq(documents.orgId, orgId), inArray(documents.id, ids)));
      return rows.map(mapDocument);
    },
    async findDocumentsPage(orgId, ids, page) {
      if (ids.length === 0) return [];
      if ((page.afterKey === null) !== (page.afterId === null)) {
        throw new StorageError(
          "[documents] findDocumentsPage requires afterKey and afterId together",
        );
      }
      const conditions = [
        eq(documents.orgId, orgId),
        eq(documents.environment, "live"),
        inArray(documents.id, [...ids]),
      ];
      if (page.afterKey !== null && page.afterId !== null) {
        conditions.push(
          // Same C ordering as the ORDER BY and the cursor built from the page's last row.
          sql`(${documents.key} COLLATE "C", ${documents.id}) > (${page.afterKey}, ${page.afterId}::uuid)`,
        );
      }
      const rows = await db
        .select({
          id: documents.id,
          key: documents.key,
          // Only a JSON string is a plain title. `->>` would also stringify numbers and booleans;
          // the scope label must fall back to the key for anything that is not a string.
          title: sql<
            string | null
          >`CASE WHEN jsonb_typeof(${documents.data}->'title') = 'string' THEN ${documents.data}->>'title' ELSE NULL END`,
        })
        .from(documents)
        .where(and(...conditions))
        .orderBy(sql`${documents.key} COLLATE "C"`, documents.id)
        .limit(page.limit + 1);
      return rows.map((row): DocumentPageRow => ({
        id: row.id,
        key: row.key,
        title: typeof row.title === "string" ? row.title : null,
      }));
    },
    async findSnapshotDocuments(orgId, snapshotId, refs) {
      if (refs.length === 0) return [];
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.snapshotId, snapshotId),
            eq(documents.environment, "preview"),
            sql`${documents.type} NOT IN ('admin_panel','admin_route')`,
            or(
              ...refs.map((ref) =>
                and(
                  eq(documents.type, ref.type),
                  eq(documents.key, ref.key),
                  eq(documents.segment, ref.segment),
                ),
              ),
            ),
          ),
        );
      return rows.map(mapDocument);
    },
    /**
     * Every preview row of one snapshot, ordered by `id`.
     *
     * `ORDER BY id` is the guarantee the preview fingerprint depends on: with an unordered read, a page
     * boundary can move between two calls while a republish updates rows in place, and a changed changeset
     * can hash the same. `id` is the primary key, so the order is total and stable.
     */
    async listSnapshotDocuments(orgId, snapshotId) {
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.snapshotId, snapshotId),
            eq(documents.environment, "preview"),
            sql`${documents.type} NOT IN ('admin_panel','admin_route')`,
          ),
        )
        .orderBy(asc(documents.id));
      return rows.map(mapDocument);
    },
    async findSnapshotDocument(orgId, snapshotId, type, key, segment) {
      const [row] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.snapshotId, snapshotId),
            eq(documents.type, type),
            eq(documents.key, key),
            eq(documents.segment, segment),
            eq(documents.environment, "preview"),
            sql`${documents.type} NOT IN ('admin_panel','admin_route')`,
          ),
        )
        .limit(1);
      return row ? mapDocument(row) : null;
    },
    async updateDocument(orgId, id, data, meta, collectionId, announce, op) {
      const patch: {
        data: Record<string, unknown>;
        updated_at: Date;
        revision: SQL | number;
        meta?: Record<string, unknown>;
        collectionId?: string | null;
      } = { data, updated_at: new Date(), revision: sql`${documents.revision} + 1` };
      if (meta !== undefined) patch.meta = meta;
      if (collectionId !== undefined) patch.collectionId = collectionId;
      // One transaction: the update and its announcement commit together (SRV-C-03).
      const write = db.transaction(async (tx) => {
        const [row] = await tx
          .update(documents)
          .set(patch)
          .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
          .returning();
        if (!row) throw new NotFoundError("Document", id);
        await refreshContentAdminProjection(tx, orgId, id);

        if (op) {
          await appendDocumentOp(tx, {
            orgId,
            documentId: id,
            op,
            documentRevision: row.revision,
            sourceRevision: null,
          });
        }

        if (announce) {
          await createPostgresOutboxStore(db).enqueue(tx, {
            orgId,
            topic: announce.topic,
            payload: announce.payload,
          });
        }

        return mapDocument(row);
      });
      return write.catch((cause): never =>
        throwIfNotificationTemplateKeyConflict(cause, orgId, {
          documentId: id,
          operation: "update",
        }),
      );
    },
    async publishDocument(orgId, id, announce, op) {
      // One transaction: the archive, the publish and the announcement commit together (SRV-C-03).
      const write = db.transaction(async (tx) => {
        const existing = await findById(tx, id);
        if (!existing || existing.orgId !== orgId) throw new NotFoundError("Document", id);

        // Archive any currently-published sibling of the same (type, key, segment, environment).
        const archivedSiblings = await tx
          .update(documents)
          .set({ status: "archived", updated_at: new Date() })
          .where(
            and(
              eq(documents.orgId, existing.orgId),
              eq(documents.type, existing.type),
              eq(documents.key, existing.key),
              eq(documents.segment, existing.segment),
              eq(documents.environment, existing.environment),
              eq(documents.status, "published"),
              sql`${documents.id} != ${id}`,
            ),
          )
          .returning({ id: documents.id });

        const [row] = await tx
          .update(documents)
          .set({ status: "published", updated_at: new Date() })
          .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
          .returning();
        if (!row) throw new NotFoundError("Document", id);
        for (const sibling of archivedSiblings) {
          await refreshContentAdminProjection(tx, orgId, sibling.id);
        }
        await refreshContentAdminProjection(tx, orgId, id);

        if (op) {
          await appendDocumentOp(tx, {
            orgId,
            documentId: id,
            op,
            documentRevision: null,
            sourceRevision: row.revision,
          });
        }

        // What just went live, recorded immutably (SRV-CX-03): editing the row later must not rewrite history.
        await tx.insert(documentVersions).values({
          orgId: row.orgId,
          documentId: row.id,
          type: row.type,
          key: row.key,
          segment: row.segment,
          environment: row.environment,
          version: row.version,
          data: row.data as Record<string, unknown>,
          meta: (row.meta ?? {}) as Record<string, unknown>,
          publishedAt: new Date(),
          publishedBy: publishedByActor(announce?.payload),
        });

        if (announce) {
          await createPostgresOutboxStore(db).enqueue(tx, {
            orgId,
            topic: announce.topic,
            payload: announce.payload,
          });
        }

        return mapDocument(row);
      });
      return write.catch((cause): never =>
        throwIfNotificationTemplateKeyConflict(cause, orgId, {
          documentId: id,
          operation: "publish",
        }),
      );
    },
    /**
     * The history of a document's live content (SRV-CX-03), newest first.
     *
     * Bounded by the document, not the tenant: the question this answers is "what did this page look like", and an unbounded tenant-wide scan would be a different
     * (and unpaged) feature.
     */
    async listVersions(orgId, documentId, page) {
      const conditions = [
        eq(documentVersions.orgId, orgId),
        eq(documentVersions.documentId, documentId),
      ];
      if (page.position) {
        conditions.push(
          sql`(${documentVersions.publishedAt}, ${documentVersions.id}) < (${page.position[0]}::timestamptz, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(documentVersions),
          cursorPublishedAt: sql<string>`to_char(${documentVersions.publishedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(documentVersions)
        .where(and(...conditions))
        .orderBy(desc(documentVersions.publishedAt), desc(documentVersions.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorPublishedAt, ...row }) => ({
        ...(row as unknown as DocumentVersionDTO),
        cursorPublishedAt,
      }));
    },

    /** The version that was live at `at`: the newest publish at or before that instant. */
    async versionAt(orgId, documentId, at) {
      const [row] = await db
        .select()
        .from(documentVersions)
        .where(
          and(
            eq(documentVersions.orgId, orgId),
            eq(documentVersions.documentId, documentId),
            lte(documentVersions.publishedAt, at),
          ),
        )
        .orderBy(desc(documentVersions.publishedAt))
        .limit(1);
      return (row as unknown as DocumentVersionDTO) ?? null;
    },

    async archiveDocument(orgId, id, announce, op) {
      // The archive and its announcement commit together when the caller supplies one (SRV-C-03).
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(documents)
          .set({ status: "archived", updated_at: new Date() })
          .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
          .returning();
        if (!row) throw new NotFoundError("Document", id);
        await refreshContentAdminProjection(tx, orgId, id);

        if (op) {
          await appendDocumentOp(tx, {
            orgId,
            documentId: id,
            op,
            documentRevision: null,
            sourceRevision: null,
          });
        }

        if (announce) {
          await createPostgresOutboxStore(db).enqueue(tx, {
            orgId,
            topic: announce.topic,
            payload: announce.payload,
          });
        }

        return mapDocument(row);
      });
    },
    async unarchiveDocument(orgId, id, op, announce) {
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(documents)
          .set({
            status: "draft",
            revision: sql`${documents.revision} + 1`,
            updated_at: new Date(),
          })
          .where(
            and(eq(documents.orgId, orgId), eq(documents.id, id), eq(documents.status, "archived")),
          )
          .returning();
        if (!row) {
          const [current] = await tx
            .select({ id: documents.id, status: documents.status })
            .from(documents)
            .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
            .limit(1);
          if (!current) throw new NotFoundError("Document", id);
          throw new ConflictError("Only an archived document can be unarchived", {
            documentId: id,
            status: current.status,
          });
        }
        await refreshContentAdminProjection(tx, orgId, id);
        await appendDocumentOp(tx, {
          orgId,
          documentId: id,
          op,
          documentRevision: row.revision,
          sourceRevision: null,
        });
        if (announce) {
          await createPostgresOutboxStore(db).enqueue(tx, {
            orgId,
            topic: announce.topic,
            payload: announce.payload,
          });
        }
        return mapDocument(row);
      });
    },
    async changeDocumentOwner(orgId, id, owner, op) {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(documents)
          .set({
            ownerType: owner?.type ?? null,
            ownerId: owner?.id ?? null,
            revision: sql`${documents.revision} + 1`,
            updated_at: new Date(),
          })
          .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
          .returning({ revision: documents.revision });
        if (!row) throw new NotFoundError("Document", id);
        await appendDocumentOp(tx, {
          orgId,
          documentId: id,
          op,
          documentRevision: row.revision,
          sourceRevision: null,
        });
      });
    },
    async getDocumentLifecycle(orgId, id, now) {
      const [row] = await db
        .select({
          status: documents.status,
          ownerType: documents.ownerType,
          ownerId: documents.ownerId,
          createdAt: documents.created_at,
          updatedAt: documents.updated_at,
        })
        .from(documents)
        .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
        .limit(1);
      if (!row) return null;
      const windowDays = 90;
      const windowStart = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
      const [usage] = await db
        .select({
          count: sql<number>`count(*)::int`,
        })
        .from(documentOps)
        .where(
          and(
            eq(documentOps.orgId, orgId),
            eq(documentOps.documentId, id),
            eq(documentOps.operation, "publish"),
            gte(documentOps.created_at, windowStart),
          ),
        );
      const [lastPublish] = await db
        .select({ at: sql<Date | null>`max(${documentOps.created_at})` })
        .from(documentOps)
        .where(
          and(
            eq(documentOps.orgId, orgId),
            eq(documentOps.documentId, id),
            eq(documentOps.operation, "publish"),
          ),
        );
      // `max(timestamp)` is returned as text by the driver, not decoded as a timestamp column.
      // Normalise before comparing it.
      const lastUsedAt = lastPublish?.at ? new Date(lastPublish.at) : null;
      const archived = row.status === "archived";
      const owner: ResourceOwnerDTO | null =
        row.ownerType === "user" || row.ownerType === "team"
          ? { type: row.ownerType, id: row.ownerId ?? "" }
          : null;
      const reasons: DocumentLifecycleDTO["stale"]["reasons"] = [];
      if (!archived) {
        if (!owner || !owner.id) reasons.push("owner_missing");
        const thirtyDays = 30 * 24 * 60 * 60 * 1000;
        if (!lastUsedAt && row.updatedAt.getTime() < now.getTime() - thirtyDays) {
          reasons.push("never_published");
        }
        if (
          lastUsedAt &&
          lastUsedAt.getTime() < now.getTime() - windowDays * 24 * 60 * 60 * 1000 &&
          row.updatedAt.getTime() < now.getTime() - windowDays * 24 * 60 * 60 * 1000
        ) {
          reasons.push("not_updated_for_period");
        }
      }
      return {
        owner: owner && owner.id ? owner : null,
        archived,
        usage: {
          signal: "publication",
          windowDays,
          count: usage?.count ?? 0,
          lastUsedAt,
        },
        stale: { isStale: reasons.length > 0, reasons },
      };
    },
    async deleteDocument(orgId, id) {
      const rows = await db
        .delete(documents)
        .where(and(eq(documents.orgId, orgId), eq(documents.id, id)))
        .returning({ id: documents.id });
      if (rows.length === 0) throw new NotFoundError("Document", id);
    },

    async findDocumentsWithDataMentioning(orgId, needle, page) {
      if (!needle.trim()) return [];
      const pattern = containsLikePattern(needle);
      const conditions = [
        eq(documents.orgId, orgId),
        sql`${documents.data}::text LIKE ${pattern} ESCAPE '\\'`,
      ];
      if (page.fromId) conditions.push(gte(documents.id, page.fromId));
      const rows = await db
        .select()
        .from(documents)
        .where(and(...conditions))
        .orderBy(asc(documents.id))
        .limit(page.limit);
      return rows.map(mapDocument);
    },

    async findDocumentsBySearchText(orgId, type, query) {
      const trimmed = query.trim();
      if (!trimmed) return [];
      const pattern = containsLikePattern(trimmed);
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.type, type),
            sql`${documents.meta}->>'searchText' ILIKE ${pattern} ESCAPE '\\'`,
          ),
        )
        .limit(50);
      return rows.map(mapDocument);
    },

    async findAssetByHash(orgId, hash) {
      const [row] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.type, "asset"),
            sql`${documents.data}->>'hash' = ${hash}`,
          ),
        )
        .orderBy(desc(documents.created_at))
        .limit(1);
      return row ? mapDocument(row) : null;
    },

    async listAssetPage(orgId, page: AssetListPageQuery): Promise<AssetListRow[]> {
      const conditions = [eq(documents.orgId, orgId), eq(documents.type, "asset")];
      if (page.position) {
        // The timestamp literal is the row's stored wall-clock value (arena default UTC), so the
        // same `::timestamp` cast round-trips it and keeps the `(org,type,created_at,id)` index usable.
        conditions.push(
          sql`(${documents.created_at} < ${page.position.createdAt}::timestamp OR (${documents.created_at} = ${page.position.createdAt}::timestamp AND ${documents.id} > ${page.position.id}::uuid))`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(documents),
          cursorCreatedAt: sql<string>`to_char(${documents.created_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(documents)
        .where(and(...conditions))
        .orderBy(desc(documents.created_at), asc(documents.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }) => ({
        asset: mapDocument(row),
        cursorCreatedAt,
      }));
    },

    async findCollectionSlug(orgId, collectionId) {
      const [row] = await db
        .select({ slug: contentCollections.slug })
        .from(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.id, collectionId)))
        .limit(1);
      return row?.slug ?? null;
    },

    async findCollectionIdBySlug(orgId, slug) {
      const [row] = await db
        .select({ id: contentCollections.id })
        .from(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.slug, slug)))
        .limit(1);
      return row?.id ?? null;
    },

    async recordDocumentOp(input) {
      /**
       * The whole body is retried, not just the INSERT, because a unique conflict can come from either
       * index:
       * - `document_ops_server_version_unique` — two writers computed the same `max(server_version)+1`;
       *   the retry recomputes a fresh number.
       * - `document_ops_client_dedup` — two requests carried the same client id/seq; the retry's
       *   pre-check finds the winner and returns its version, so the op is deduped rather than doubled.
       */
      return retryOnUniqueViolation(async () => {
        if (input.clientId && input.clientSeq !== undefined) {
          const [existing] = await db
            .select({ serverVersion: documentOps.serverVersion })
            .from(documentOps)
            .where(
              and(
                eq(documentOps.clientId, input.clientId),
                eq(documentOps.clientSeq, input.clientSeq),
              ),
            )
            .limit(1);
          if (existing) {
            return { serverVersion: existing.serverVersion };
          }
        }

        const payloadJson = input.payload != null ? JSON.stringify(input.payload) : null;

        const [inserted] = await db.execute<{ server_version: string }>(sql`
          INSERT INTO document_ops (
            org_id, document_id, server_version, operation,
            actor_type, actor_id, on_behalf_of, task_id, client_id, client_seq, payload
          )
          VALUES (
            ${input.orgId},
            ${input.documentId},
            (
              SELECT coalesce(max(server_version), 0::bigint) + 1
              FROM document_ops
              WHERE org_id = ${input.orgId} AND document_id = ${input.documentId}
            ),
            ${input.operation},
            ${input.audit.actorType},
            ${input.audit.actorId},
            ${input.audit.onBehalfOf ?? null},
            ${input.audit.taskId ?? null},
            ${input.clientId ?? null},
            ${input.clientSeq ?? null},
            ${payloadJson}::jsonb
          )
          RETURNING server_version
        `);

        const serverVersion = Number(inserted?.server_version ?? 1);
        return { serverVersion };
      });
    },

    async listDocumentOps(input) {
      const limit = input.limit ?? 50;
      const conditions = [
        eq(documentOps.orgId, input.orgId),
        eq(documentOps.documentId, input.documentId),
      ];
      if (input.fromVersion !== undefined) {
        conditions.push(gte(documentOps.serverVersion, input.fromVersion));
      }
      if (input.cursorVersion !== undefined) {
        conditions.push(
          input.order === "desc"
            ? lt(documentOps.serverVersion, input.cursorVersion)
            : gt(documentOps.serverVersion, input.cursorVersion),
        );
      }
      if (input.from) conditions.push(gte(documentOps.created_at, input.from));
      if (input.to) conditions.push(lte(documentOps.created_at, input.to));
      if (input.actor) {
        const actorCondition = or(
          eq(documentOps.actorId, input.actor),
          eq(documentOps.onBehalfOf, input.actor),
        );
        if (actorCondition) conditions.push(actorCondition);
      }
      if (input.action) conditions.push(eq(documentOps.operation, input.action));
      if (input.changedField) {
        const field = input.changedField;
        const escapedField = escapeLikeLiteral(field);
        conditions.push(
          sql`(
            EXISTS (
              SELECT 1 FROM jsonb_array_elements(coalesce(${documentOps.payload}->'changes', '[]'::jsonb)) AS c
              WHERE c->>'field' = ${field}
            )
            OR EXISTS (
              SELECT 1 FROM jsonb_array_elements(coalesce(${documentOps.payload}->'patch', '[]'::jsonb)) AS p
              WHERE p->>'path' = ${`/${field}`}
                 OR p->>'path' LIKE ${`/${escapedField}/%`} ESCAPE '\\'
                 OR p->>'path' LIKE ${`/${escapedField}[%`} ESCAPE '\\'
            )
          )`,
        );
      }

      const rows = await db
        .select()
        .from(documentOps)
        .where(and(...conditions))
        .orderBy(
          input.order === "desc" ? desc(documentOps.serverVersion) : asc(documentOps.serverVersion),
        )
        .limit(limit);

      return rows.map(mapDocumentOp);
    },
    ...createPlatformAdminDocumentMethods(db),
  };
}

function mapDocumentOp(row: typeof documentOps.$inferSelect): DocumentOpDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    documentId: row.documentId,
    serverVersion: row.serverVersion,
    operation: row.operation,
    actorType: row.actorType,
    actorId: row.actorId,
    onBehalfOf: row.onBehalfOf,
    taskId: row.taskId,
    clientId: row.clientId,
    clientSeq: row.clientSeq,
    payload: row.payload ?? null,
    documentRevision: row.documentRevision ?? null,
    sourceRevision: row.sourceRevision ?? null,
    changes: changesFromPayload(row.payload),
    createdAt: row.created_at,
  };
}

async function findRow(
  db: DbOrTx,
  orgId: string,
  type: string,
  key: string,
): Promise<DocumentRow | null> {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.type, type), eq(documents.key, key)));
  return row ?? null;
}

type DbOrTx = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

async function findById(db: DbOrTx, id: string): Promise<DocumentRow | null> {
  const [row] = await db.select().from(documents).where(eq(documents.id, id));
  return row ?? null;
}

async function latestVersion(
  db: DbOrTx,
  orgId: string,
  type: string,
  key: string,
  segment: string,
  environment: DocumentEnvironment = "live",
): Promise<number | null> {
  const rows = await db
    .select({ version: documents.version })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.type, type),
        eq(documents.key, key),
        eq(documents.segment, segment),
        eq(documents.environment, environment),
      ),
    )
    .orderBy(desc(documents.version))
    .limit(1);
  return rows[0]?.version ?? null;
}

type ContentTypeRow = typeof documentTypes.$inferSelect;

function mapDocument(row: DocumentRow): DocumentDTO {
  return mapDocumentRow(row);
}

type PublicationRow = typeof documentPublications.$inferSelect;

function mapPublication(row: PublicationRow): ContentPublicationSlice {
  return {
    documentId: row.documentId,
    scope: row.scope === "shared" ? "shared" : "locale",
    locale: row.locale,
    data: (row.data ?? {}) as Record<string, unknown>,
    sourceVersion: row.sourceVersion,
    publishedAt: row.publishedAt,
    publishedBy: row.publishedBy,
  };
}

/** One slice write inside the publish transaction; selecting the same locale again replaces only that slice. */
async function upsertPublication(
  tx: DbOrTx,
  input: ContentPublicationWrite,
  scope: "shared" | "locale",
  locale: string,
  data: Record<string, unknown>,
  now: Date,
): Promise<ContentPublicationSlice> {
  const [row] = await tx
    .insert(documentPublications)
    .values({
      orgId: input.orgId,
      documentId: input.documentId,
      scope,
      locale,
      data,
      sourceVersion: input.expectedRevision,
      publishedAt: now,
      publishedBy: input.actorId ?? null,
    })
    .onConflictDoUpdate({
      target: [
        documentPublications.documentId,
        documentPublications.scope,
        documentPublications.locale,
      ],
      set: {
        data,
        sourceVersion: input.expectedRevision,
        publishedAt: now,
        publishedBy: input.actorId ?? null,
      },
    })
    .returning();
  if (!row) throw new StorageError("Failed to publish content slice");
  return mapPublication(row);
}

function mapSnapshot(row: typeof contentSnapshots.$inferSelect): ContentSnapshotDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    label: row.label,
    state: row.state as ContentSnapshotDTO["state"],
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    promotedAt: row.promotedAt ?? null,
  };
}

function mapContentType(row: ContentTypeRow): ContentTypeDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    schema: row.schema as unknown as ContentTypeSchema,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTenantSettings(row: DocumentRow): TenantSettingsDTO {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const seo = (data.seo ?? {}) as Record<string, unknown>;
  const integrations = (data.integrations ?? {}) as Record<string, unknown>;
  const commsVerification = readCommsVerification(data.commsVerification);
  return {
    id: row.id,
    orgId: row.orgId,
    slug: typeof data.slug === "string" && data.slug.trim() !== "" ? data.slug.trim() : null,
    locales: Array.isArray(data.locales)
      ? data.locales.filter((value): value is string => typeof value === "string")
      : [],
    defaultLocale:
      typeof data.defaultLocale === "string" && data.defaultLocale.trim() !== ""
        ? data.defaultLocale
        : null,
    missingLocalePolicy:
      (data.missingLocalePolicy as MissingLocalePolicy | undefined) ??
      DEFAULT_MISSING_LOCALE_POLICY,
    seo: {
      metaTitleTemplate: seo.metaTitleTemplate as string | undefined,
      metaDescription: seo.metaDescription as string | undefined,
      ogImage: parseDocumentRef(seo.ogImage) ?? undefined,
      twitterCard: seo.twitterCard as string | undefined,
      canonicalDomain: seo.canonicalDomain as string | undefined,
    },
    integrations: settleIntegrations(integrations) as TenantSettingsDTO["integrations"],
    ...(commsVerification ? { commsVerification } : {}),
    auth: normalizeAuthConfig(data.auth),
    branding:
      data.branding && typeof data.branding === "object" && !Array.isArray(data.branding)
        ? (data.branding as TenantSettingsDTO["branding"])
        : {},
    // Read defensively: the column is jsonb, so the row is the only validator between a hand-edited
    // document and the action-ceiling resolver. Only `actionsPerRun` survives; stored dev documents
    // with the deleted limit authority (`agentBudget`, `agentRuntimePolicy`, old `agentPolicies` limit
    // fields) are ignored/reset on read rather than kept as a second authority.
    agentPolicies: readAgentPolicies(data.agentPolicies),
    extensions: Array.isArray(data.extensions)
      ? data.extensions.filter((value): value is string => typeof value === "string")
      : [],
    publishableKey:
      typeof data.publishableKey === "string" && data.publishableKey.trim() !== ""
        ? data.publishableKey.trim()
        : null,
  };
}
