import { and, asc, eq, getTableColumns, inArray, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type { NewPreviewComment, PreviewCommentRow, PreviewCommentStore } from "../comments";
import { previewComments } from "../schema";

/**
 * The `preview_comments` adapter.
 *
 * Built here and injected by the composition root, like every other domain store (SRV-C-08): the preview
 * domain imports no drizzle client and owns no connection. The mapping is the only place a column becomes a
 * domain row, so `author_kind` is validated on the way out rather than cast — a row written by a bug or a
 * migration with a new value must fail closed as "member", not become an unknown wire value.
 */
function authorKindOf(value: string): PreviewCommentRow["authorKind"] {
  return value === "reviewer" ? "reviewer" : "member";
}

function mapRow(row: typeof previewComments.$inferSelect): PreviewCommentRow {
  return {
    id: row.id,
    orgId: row.orgId,
    snapshotId: row.snapshotId,
    pageKey: row.pageKey,
    elementId: row.elementId,
    elementPath: row.elementPath,
    locale: row.locale,
    body: row.body,
    authorKind: authorKindOf(row.authorKind),
    authorId: row.authorId,
    shareId: row.shareId,
    resolvedAt: row.resolvedAt,
    resolvedBy: row.resolvedBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createPostgresPreviewStore(db: Database): PreviewCommentStore {
  return {
    async insertComment(input: NewPreviewComment): Promise<PreviewCommentRow> {
      const [row] = await db
        .insert(previewComments)
        .values({
          orgId: input.orgId,
          snapshotId: input.snapshotId,
          pageKey: input.pageKey,
          elementId: input.elementId,
          elementPath: input.elementPath,
          locale: input.locale,
          body: input.body,
          authorKind: input.authorKind,
          authorId: input.authorId,
          shareId: input.shareId,
          createdAt: input.createdAt ?? new Date(),
          updatedAt: new Date(),
        })
        .returning();
      if (!row) throw new StorageError("Failed to create preview comment");
      return mapRow(row);
    },

    async listCommentsForPage(orgId, pageKeys, page): Promise<PreviewCommentRow[]> {
      const conditions = [
        eq(previewComments.orgId, orgId),
        inArray(previewComments.pageKey, [...pageKeys]),
      ];
      if (page?.position) {
        conditions.push(
          sql`(${previewComments.createdAt}, ${previewComments.id}) > (${page.position[0]}::timestamptz, ${page.position[1]}::uuid)`,
        );
      }
      if (!page) {
        const rows = await db
          .select()
          .from(previewComments)
          .where(and(...conditions))
          .orderBy(asc(previewComments.createdAt), asc(previewComments.id));
        return rows.map(mapRow);
      }
      const rows = await db
        .select({
          ...getTableColumns(previewComments),
          cursorCreatedAt: sql<string>`to_char(${previewComments.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        })
        .from(previewComments)
        .where(and(...conditions))
        .orderBy(asc(previewComments.createdAt), asc(previewComments.id))
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }) => ({
        ...mapRow(row as typeof previewComments.$inferSelect),
        cursorCreatedAt,
      }));
    },

    async listCommentsForSnapshot(orgId: string, snapshotId: string): Promise<PreviewCommentRow[]> {
      const rows = await db
        .select()
        .from(previewComments)
        .where(and(eq(previewComments.orgId, orgId), eq(previewComments.snapshotId, snapshotId)))
        .orderBy(asc(previewComments.createdAt));
      return rows.map(mapRow);
    },

    async findComment(orgId: string, id: string): Promise<PreviewCommentRow | null> {
      const [row] = await db
        .select()
        .from(previewComments)
        .where(and(eq(previewComments.orgId, orgId), eq(previewComments.id, id)))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async setResolved(
      orgId: string,
      id: string,
      resolved: { at: Date; by: string } | null,
    ): Promise<PreviewCommentRow | null> {
      const [row] = await db
        .update(previewComments)
        .set({
          resolvedAt: resolved ? resolved.at : null,
          resolvedBy: resolved ? resolved.by : null,
          updatedAt: new Date(),
        })
        .where(and(eq(previewComments.orgId, orgId), eq(previewComments.id, id)))
        .returning();
      return row ? mapRow(row) : null;
    },
  };
}
