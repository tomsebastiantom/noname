import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, inArray, ne, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type { DocumentDTO, DocumentVersionListRow } from "../../../kernel/documents/ports";
import {
  ConflictError,
  StorageError,
} from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  uniqueViolationConstraint,
} from "../../../kernel/errors/postgres-errors";
import type {
  PlatformAdminDocumentType,
  PlatformAdminListFilter,
  PlatformAdminListPageParams,
  PlatformAdminSnapshotRecord,
  PlatformAdminStore,
  PlatformAdminWriteAudit,
  PlatformAdminWriteTx,
} from "../../platform-admin/ports";
import { documents, documentVersions } from "../schema";
import { mapDocumentRow } from "./document-row";

type DbLike = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Two-key advisory-lock namespace for the platform-wide admin registry, separate from other org locks. */
export const PLATFORM_ADMIN_LOCK_NAMESPACE = "noname:platform-admin:registry";

const ADMIN_ROUTE_PATH_CONSTRAINTS = new Set([
  "documents_admin_route_platform_path_unique",
  "documents_admin_route_tenant_path_unique",
]);

export type PlatformAdminDocumentMethods = Omit<
  PlatformAdminStore,
  "findDocumentById" | "findDocumentsByIds"
>;

function snapshotOf(row: {
  documentId: string;
  version: number;
  data: unknown;
  publishedAt: Date;
  publishedBy: string | null;
}): PlatformAdminSnapshotRecord {
  return {
    documentId: row.documentId,
    revision: row.version,
    data: (row.data ?? {}) as Record<string, unknown>,
    publishedAt: row.publishedAt,
    publishedBy: row.publishedBy,
  };
}

async function latestSnapshotRows(
  db: DbLike,
  orgId: string,
  type: PlatformAdminDocumentType,
  documentId?: string,
): Promise<PlatformAdminSnapshotRecord[]> {
  const conditions = [eq(documentVersions.orgId, orgId), eq(documentVersions.type, type)];
  if (documentId) conditions.push(eq(documentVersions.documentId, documentId));
  const rows = await db
    .select({
      documentId: documentVersions.documentId,
      version: documentVersions.version,
      data: documentVersions.data,
      publishedAt: documentVersions.publishedAt,
      publishedBy: documentVersions.publishedBy,
    })
    .from(documentVersions)
    .where(and(...conditions))
    // The publication revision is monotonic per document and is the authority for "latest".
    // Wall-clock timestamps can tie or move backwards across hosts/transactions; publishedAt is
    // only a tie-breaker, followed by the row id.
    .orderBy(
      desc(documentVersions.version),
      desc(documentVersions.publishedAt),
      desc(documentVersions.id),
    );
  const seen = new Set<string>();
  const latest: PlatformAdminSnapshotRecord[] = [];
  for (const row of rows) {
    if (seen.has(row.documentId)) continue;
    seen.add(row.documentId);
    latest.push(snapshotOf(row));
  }
  return latest;
}

/**
 * Append the privileged admin operation to `document_ops` on the SAME transaction as the mutation.
 *
 * The caller holds the per-org platform-admin advisory lock, so `max(server_version) + 1` is
 * serialised for this org's admin documents. Any audit failure aborts the row write too.
 */
async function appendAdminOp(
  db: DbLike,
  input: {
    orgId: string;
    documentId: string;
    audit: PlatformAdminWriteAudit;
  },
): Promise<void> {
  const payloadJson = input.audit.payload != null ? JSON.stringify(input.audit.payload) : null;
  await db.execute(sql`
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
      ${input.audit.operation},
      ${input.audit.audit.actorType},
      ${input.audit.audit.actorId},
      ${input.audit.audit.onBehalfOf ?? null},
      ${input.audit.audit.taskId ?? null},
      NULL,
      NULL,
      ${payloadJson}::jsonb
    )
  `);
}

async function listAdminRows(
  db: DbLike,
  orgId: string,
  type: PlatformAdminDocumentType,
  filters: PlatformAdminListFilter,
  page: PlatformAdminListPageParams,
) {
  const conditions = [eq(documents.orgId, orgId), eq(documents.type, type)];
  if (filters.status) conditions.push(eq(documents.status, filters.status));
  if (filters.surface && type === "admin_route") {
    conditions.push(sql`${documents.data}->>'surface' = ${filters.surface}`);
  }
  const term = filters.q?.trim();
  if (term) {
    const pattern = `%${term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}%`;
    conditions.push(sql`(
      coalesce(${documents.data}->>'title', '') ILIKE ${pattern} ESCAPE '\\'
      OR coalesce(${documents.data}->>'path', '') ILIKE ${pattern} ESCAPE '\\'
      OR coalesce(${documents.data}->>'section', '') ILIKE ${pattern} ESCAPE '\\'
      OR coalesce(${documents.data}->>'description', '') ILIKE ${pattern} ESCAPE '\\'
    )`);
  }
  if (page.position) {
    conditions.push(
      sql`(${documents.updated_at}, ${documents.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
    );
  }
  const rows = await db
    .select({
      ...getTableColumns(documents),
      cursorUpdatedAt: sql<string>`to_char(${documents.updated_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
    })
    .from(documents)
    .where(and(...conditions))
    .orderBy(desc(documents.updated_at), desc(documents.id))
    .limit(page.limit + 1);
  return rows.map(({ cursorUpdatedAt, ...row }) => ({
    ...mapDocumentRow(row),
    cursorUpdatedAt,
  }));
}

async function listPublishedRows(
  db: DbLike,
  orgId: string,
  type: PlatformAdminDocumentType,
): Promise<DocumentDTO[]> {
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.type, type),
        eq(documents.status, "published"),
        eq(documents.environment, "live"),
      ),
    )
    .orderBy(asc(documents.id));
  return rows.map(mapDocumentRow);
}

async function listOpenRoutes(db: DbLike, orgId: string): Promise<DocumentDTO[]> {
  const rows = await db
    .select()
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.type, "admin_route"),
        ne(documents.status, "archived"),
      ),
    )
    .orderBy(asc(documents.id));
  return rows.map(mapDocumentRow);
}

async function findDocumentRow(
  db: DbLike,
  orgId: string,
  id: string,
): Promise<DocumentDTO | null> {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, id)));
  return row ? mapDocumentRow(row) : null;
}

async function findDocumentRowsByIds(
  db: DbLike,
  orgId: string,
  ids: string[],
): Promise<DocumentDTO[]> {
  if (ids.length === 0) return [];
  const unique = [...new Set(ids)];
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), inArray(documents.id, unique)));
  return rows.map(mapDocumentRow);
}

function createWriteTx(tx: DbLike): PlatformAdminWriteTx {
  return {
    findDocumentById: (orgId, id) => findDocumentRow(tx, orgId, id),
    findDocumentsByIds: (orgId, ids) => findDocumentRowsByIds(tx, orgId, ids),
    listOpenPlatformAdminRoutes: (orgId) => listOpenRoutes(tx, orgId),
    listPublishedPlatformAdminRows: (orgId, type) => listPublishedRows(tx, orgId, type),

    async getLatestPlatformAdminSnapshot(orgId, documentId, type) {
      return (await latestSnapshotRows(tx, orgId, type, documentId))[0] ?? null;
    },

    listLatestPlatformAdminSnapshots: (orgId, type) => latestSnapshotRows(tx, orgId, type),

    async insertPlatformAdminDraft(input) {
      const [row] = await tx
        .insert(documents)
        .values({
          ...(input.id ? { id: input.id } : {}),
          orgId: input.orgId,
          type: input.type,
          key: input.key ?? randomUUID(),
          revision: 1,
          schemaVersion: 1,
          segment: "default",
          environment: "live",
          status: "draft",
          data: input.data,
        })
        .returning();
      if (!row) throw new StorageError("Admin definition insert returned no row");
      const mapped = mapDocumentRow(row);
      await appendAdminOp(tx, {
        orgId: input.orgId,
        documentId: mapped.id,
        audit: input.audit,
      });
      return mapped;
    },

    async savePlatformAdminDraft(input) {
      const nextRevision = input.expectedRevision + 1;
      const [row] = await tx
        .update(documents)
        .set({ data: input.data, revision: nextRevision, updated_at: new Date() })
        .where(
          and(
            eq(documents.orgId, input.orgId),
            eq(documents.id, input.id),
            eq(documents.type, input.type),
            eq(documents.revision, input.expectedRevision),
            ne(documents.status, "archived"),
          ),
        )
        .returning();
      if (!row) return null;
      const mapped = mapDocumentRow(row);
      await appendAdminOp(tx, {
        orgId: input.orgId,
        documentId: mapped.id,
        audit: input.audit,
      });
      return mapped;
    },

    async publishPlatformAdminDocument(input) {
      const nextRevision = input.expectedRevision + 1;
      const [row] = await tx
        .update(documents)
        .set({ revision: nextRevision, status: "published", updated_at: new Date() })
        .where(
          and(
            eq(documents.orgId, input.orgId),
            eq(documents.id, input.id),
            eq(documents.type, input.type),
            eq(documents.revision, input.expectedRevision),
            ne(documents.status, "archived"),
          ),
        )
        .returning();
      if (!row) return null;
      const mapped = mapDocumentRow(row);
      await tx.insert(documentVersions).values({
        orgId: row.orgId,
        documentId: row.id,
        type: row.type,
        key: row.key,
        segment: row.segment,
        environment: row.environment,
        version: nextRevision,
        data: row.data as Record<string, unknown>,
        meta: (row.meta ?? {}) as Record<string, unknown>,
        publishedAt: new Date(),
        publishedBy: input.publishedBy ?? null,
      });
      await appendAdminOp(tx, {
        orgId: input.orgId,
        documentId: mapped.id,
        audit: input.audit,
      });
      return mapped;
    },

    async archivePlatformAdminDocument(input) {
      const [row] = await tx
        .update(documents)
        .set({
          revision: input.expectedRevision + 1,
          status: "archived",
          updated_at: new Date(),
        })
        .where(
          and(
            eq(documents.orgId, input.orgId),
            eq(documents.id, input.id),
            eq(documents.type, input.type),
            eq(documents.revision, input.expectedRevision),
            ne(documents.status, "archived"),
          ),
        )
        .returning();
      if (!row) return null;
      const mapped = mapDocumentRow(row);
      await appendAdminOp(tx, {
        orgId: input.orgId,
        documentId: mapped.id,
        audit: input.audit,
      });
      return mapped;
    },
  };
}

/**
 * Platform-admin registry methods on the shared `documents` storage.
 *
 * Kept beside the other document adapters: one physical store, one row mapper, no second database.
 * `revision` is the CAS token. Every mutation runs in a transaction that first takes the two-key
 * org/registry advisory lock, so reference checks, anti-lockout counts, semantic path checks, the
 * CAS write, its publication snapshot and its `document_ops` audit are one serialised unit.
 */
export function createPlatformAdminDocumentMethods(db: Database): PlatformAdminDocumentMethods {
  return {
    listPlatformAdminRows: (orgId, type, filters, page) =>
      listAdminRows(db, orgId, type, filters, page),

    listOpenPlatformAdminRoutes: (orgId) => listOpenRoutes(db, orgId),

    listPublishedPlatformAdminRows: (orgId, type) => listPublishedRows(db, orgId, type),

    async getLatestPlatformAdminSnapshot(orgId, documentId, type) {
      return (await latestSnapshotRows(db, orgId, type, documentId))[0] ?? null;
    },

    listLatestPlatformAdminSnapshots: (orgId, type) => latestSnapshotRows(db, orgId, type),

    async listPlatformAdminVersions(orgId, documentId, page) {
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
        ...(row as unknown as DocumentVersionListRow),
        cursorPublishedAt,
      }));
    },

    withPlatformAdminTransaction(orgId, work) {
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtext(${PLATFORM_ADMIN_LOCK_NAMESPACE}), hashtext(${orgId}))`,
        );
        try {
          return await work(createWriteTx(tx));
        } catch (error) {
          if (isPostgresUniqueViolation(error)) {
            const constraint = uniqueViolationConstraint(error);
            if (constraint && ADMIN_ROUTE_PATH_CONSTRAINTS.has(constraint)) {
              throw new ConflictError(
                "An admin route already exists for this path on the selected surface",
                { reason: "duplicate_path" },
              );
            }
          }
          throw error;
        }
      });
    },
  };
}
