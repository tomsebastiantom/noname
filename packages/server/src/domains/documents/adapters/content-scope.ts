import { and, eq, inArray, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type { ContentTeamScopePort } from "../../../kernel/documents/ports/content-scope";
import { contentAdminEntries, contentCollections, contentTeams, documents } from "../schema";

/**
 * The content-scope reads and writes that other domains need, expressed as an adapter over the documents tables.
 *
 * `SRV-C-04`: auth's scope code was importing `documents/schema` to list, create, delete and check teams, which made one domain's table another domain's
 * dependency. This adapter is the seam: the SQL stays where the table lives, and callers take the port.
 */

export type { ContentTeamScopePort };

export function createContentTeamScope(db: Database): ContentTeamScopePort {
  return {
    async listTeams(orgId) {
      const rows = await db.select().from(contentTeams).where(eq(contentTeams.orgId, orgId));
      return rows.map((row) => ({ slug: row.slug, label: row.label }));
    },

    async upsertTeam(orgId, slug, label) {
      await db
        .insert(contentTeams)
        .values({ orgId, slug, label })
        .onConflictDoUpdate({
          target: [contentTeams.orgId, contentTeams.slug],
          set: { label },
        });
    },

    async deleteTeam(orgId, slug) {
      await db
        .delete(contentTeams)
        .where(and(eq(contentTeams.orgId, orgId), eq(contentTeams.slug, slug)));
    },

    async upsertCollection(input) {
      await db
        .insert(contentCollections)
        .values({
          orgId: input.orgId,
          slug: input.slug,
          label: input.label,
          parentId: input.parentId,
        })
        .onConflictDoUpdate({
          target: [contentCollections.orgId, contentCollections.slug],
          set: { label: input.label },
        });
    },

    async countChildCollections(orgId, parentId) {
      const rows = await db
        .select({ id: contentCollections.id })
        .from(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.parentId, parentId)));
      return rows.length;
    },

    async detachDocumentsFromCollection(collectionId) {
      await db.transaction(async (tx) => {
        const detached = await tx
          .update(documents)
          .set({ collectionId: null })
          .where(eq(documents.collectionId, collectionId))
          .returning({ id: documents.id });
        if (detached.length === 0) return;
        // The projection's folder is a query/sort column, so detaching a deleted folder must reach
        // it in the same transaction rather than waiting for the next content save.
        await tx
          .update(contentAdminEntries)
          .set({ collectionId: null })
          .where(
            inArray(
              contentAdminEntries.documentId,
              detached.map((row) => row.id),
            ),
          );
      });
    },

    async deleteCollection(orgId, slug) {
      await db
        .delete(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.slug, slug)));
    },

    async collectionIdBySlug(orgId, slug) {
      const [row] = await db
        .select({ id: contentCollections.id })
        .from(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.slug, slug)))
        .limit(1);
      return row?.id ?? null;
    },

    async collectionSlugById(orgId, id) {
      const [row] = await db
        .select({ slug: contentCollections.slug })
        .from(contentCollections)
        .where(and(eq(contentCollections.orgId, orgId), eq(contentCollections.id, id)))
        .limit(1);
      return row?.slug ?? null;
    },

    async listCollections(orgId) {
      const rows = await db
        .select()
        .from(contentCollections)
        .where(eq(contentCollections.orgId, orgId));
      return rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        label: row.label,
        parentId: row.parentId ?? null,
      }));
    },

    async teamExists(orgId, slug) {
      const [row] = await db
        .select({ slug: contentTeams.slug })
        .from(contentTeams)
        .where(and(eq(contentTeams.orgId, orgId), eq(contentTeams.slug, slug)))
        .limit(1);
      return row !== undefined;
    },
  };
}

/**
 * Every org that has a `tenant_settings` document, with the slug the directory needs — the only existing source of truth for "this org is a tenant".
 *
 * Lives here because the query is over the documents table; the tenant directory takes it as a source rather than reaching for the table itself (SRV-C-04).
 */
export async function listTenantSettingsSlugs(
  db: Database,
): Promise<{ orgId: string; slug: string | null }[]> {
  return db
    .select({
      orgId: documents.orgId,
      slug: sql<string | null>`${documents.data}->>'slug'`,
    })
    .from(documents)
    .where(and(eq(documents.type, "tenant_settings"), eq(documents.key, "default")));
}
