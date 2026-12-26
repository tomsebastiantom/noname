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

/**
 * `COLLATE "C"` is not a detail: the auth scope merges candidate batches with the same UTF-8 byte
 * order, while a database with a locale collation would order non-ASCII slugs differently. The
 * WHERE bound, the ORDER BY and the cursor are therefore all C-ordered; otherwise a page could skip
 * or repeat a row at a non-ASCII boundary.
 */
const SLUG_ORDER = sql`${contentTeams.slug} COLLATE "C"`;
const COLLECTION_SLUG_ORDER = sql`${contentCollections.slug} COLLATE "C"`;

export function createContentTeamScope(db: Database): ContentTeamScopePort {
  return {
    async listTeamsPage(orgId, query) {
      if (query.slugs !== undefined && query.slugs.length === 0) return [];
      const conditions = [eq(contentTeams.orgId, orgId)];
      if (query.slugs !== undefined) {
        conditions.push(inArray(contentTeams.slug, [...query.slugs]));
      }
      if (query.afterSlug !== null) {
        conditions.push(sql`${SLUG_ORDER} > ${query.afterSlug}`);
      }
      return db
        .select({ slug: contentTeams.slug, label: contentTeams.label })
        .from(contentTeams)
        .where(and(...conditions))
        .orderBy(SLUG_ORDER)
        .limit(query.limit + 1);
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

    async listCollectionsPage(orgId, query) {
      if (query.slugs !== undefined && query.slugs.length === 0) return [];
      const conditions = [eq(contentCollections.orgId, orgId)];
      if (query.slugs !== undefined) {
        conditions.push(inArray(contentCollections.slug, [...query.slugs]));
      }
      if (query.q) {
        // The explicit `und-x-icu` collation makes the case mapping Unicode-aware regardless of the
        // database's default (or `C`) collation: lower('Éclair') is 'éclair' even when the server
        // folds ASCII only. `strpos` keeps the search term a literal substring (no LIKE wildcard
        // interpretation), and the service has already trimmed/lowercased it.
        conditions.push(
          sql`(strpos(lower(${contentCollections.slug} COLLATE "und-x-icu"), ${query.q}) > 0 OR strpos(lower(${contentCollections.label} COLLATE "und-x-icu"), ${query.q}) > 0)`,
        );
      }
      if (query.afterSlug !== null) {
        if (query.afterId) {
          conditions.push(
            sql`(${COLLECTION_SLUG_ORDER}, ${contentCollections.id}) > (${query.afterSlug}, ${query.afterId}::uuid)`,
          );
        } else {
          conditions.push(sql`${COLLECTION_SLUG_ORDER} > ${query.afterSlug}`);
        }
      }
      const rows = await db
        .select({
          id: contentCollections.id,
          slug: contentCollections.slug,
          label: contentCollections.label,
          parentId: contentCollections.parentId,
        })
        .from(contentCollections)
        .where(and(...conditions))
        .orderBy(COLLECTION_SLUG_ORDER, contentCollections.id)
        .limit(query.limit + 1);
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
