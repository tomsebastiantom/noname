import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, ne, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type {
  DocumentVersionDTO,
  DocumentVersionListRow,
} from "../../../kernel/documents/ports";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { isPostgresUniqueViolation } from "../../../kernel/errors/postgres-errors";
import type { PlatformAdminStore } from "../../platform-admin/ports";
import { documents, documentVersions } from "../schema";
import { mapDocumentRow } from "./document-row";

type PlatformAdminDocumentMethods = Pick<
  PlatformAdminStore,
  | "listPlatformAdminRows"
  | "listPlatformAdminRoutesByPath"
  | "listPublishedPlatformAdminRows"
  | "createPlatformAdminDraft"
  | "savePlatformAdminDraft"
  | "publishPlatformAdminDocument"
  | "archivePlatformAdminDocument"
  | "listPlatformAdminVersions"
>;

function isDuplicatePathViolation(error: unknown): boolean {
  return isPostgresUniqueViolation(error);
}

function duplicatePathConflict(error: unknown): ConflictError | null {
  if (!isDuplicatePathViolation(error)) return null;
  return new ConflictError(
    "An admin route already exists for this path on the selected surface",
    { reason: "duplicate_path" },
  );
}

/**
 * Platform-admin registry methods on the shared `documents` storage.
 *
 * Kept beside the other document adapters: one physical store, one row mapper, no second database.
 * `revision` is the CAS token; publish and archive also bump it so a lifecycle command cannot act on
 * a reviewed revision that has since moved. Publication appends to `document_versions` inside the
 * same transaction as the status flip.
 */
export function createPlatformAdminDocumentMethods(db: Database): PlatformAdminDocumentMethods {
  return {
    async listPlatformAdminRows(orgId, type, filters, page) {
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
    },

    async listPlatformAdminRoutesByPath(orgId, path) {
      const rows = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.type, "admin_route"),
            ne(documents.status, "archived"),
            sql`${documents.data}->>'path' = ${path}`,
          ),
        );
      return rows.map(mapDocumentRow);
    },

    async listPublishedPlatformAdminRows(orgId, type) {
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
    },

    async createPlatformAdminDraft(input) {
      try {
        const [row] = await db
          .insert(documents)
          .values({
            orgId: input.orgId,
            type: input.type,
            key: randomUUID(),
            revision: 1,
            schemaVersion: 1,
            segment: "default",
            environment: "live",
            status: "draft",
            data: input.data,
          })
          .returning();
        if (!row) throw new Error("admin definition insert returned no row");
        return mapDocumentRow(row);
      } catch (error) {
        const conflict = duplicatePathConflict(error);
        if (conflict) throw conflict;
        throw error;
      }
    },

    async savePlatformAdminDraft(input) {
      try {
        return await db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(documents)
            .where(
              and(
                eq(documents.orgId, input.orgId),
                eq(documents.id, input.id),
                eq(documents.type, input.type),
              ),
            )
            .limit(1);
          if (!existing || existing.status === "archived") return null;
          if (existing.revision !== input.expectedRevision) return null;
          const nextRevision = input.expectedRevision + 1;
          const keepPublished = input.keepPublished === true && existing.status === "published";
          const nextStatus: "draft" | "published" | "archived" = keepPublished
            ? "published"
            : existing.status === "published"
              ? "draft"
              : existing.status;
          const [row] = await tx
            .update(documents)
            .set({
              data: input.data,
              revision: nextRevision,
              status: nextStatus,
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
          if (keepPublished) {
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
          }
          return mapDocumentRow(row);
        });
      } catch (error) {
        const conflict = duplicatePathConflict(error);
        if (conflict) throw conflict;
        throw error;
      }
    },

    async publishPlatformAdminDocument(input) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(documents)
          .where(
            and(
              eq(documents.orgId, input.orgId),
              eq(documents.id, input.id),
              eq(documents.type, input.type),
            ),
          )
          .limit(1);
        if (!existing || existing.status === "archived") return null;
        if (existing.revision !== input.expectedRevision) return null;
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
        return mapDocumentRow(row);
      });
    },

    async archivePlatformAdminDocument(input) {
      return db.transaction(async (tx) => {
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
        return row ? mapDocumentRow(row) : null;
      });
    },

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
        ...(row as unknown as DocumentVersionDTO),
        cursorPublishedAt,
      }));
    },
  };
}
