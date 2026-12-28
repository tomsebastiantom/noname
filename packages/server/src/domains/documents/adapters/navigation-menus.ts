import { and, asc, eq } from "drizzle-orm";
import { ADMIN_NAVIGATION_CONTENT_TYPE } from "@noname/contracts";
import type { Database } from "../../../drizzle";
import type { PlatformAdminNavigationReader } from "../../platform-admin/ports";
import { documentPublications, documents } from "../schema";

/**
 * Published-only, platform-org `navigation_menu` reader (RFC — Admin navigation menus as content,
 * 2026-12-28, L140).
 *
 * The admin manifest reads the platform org's navigation entries server-side through this adapter:
 * no tenant-authenticated content HTTP call, and never the mutable `documents.data` draft. The join
 * targets the `document_publications` **shared** slice (navigation fields are non-localizable) and
 * requires the live, entry-level `published` status. A published row whose shared slice is missing
 * still returns `{ data: {} }` so projection fails closed (`INVALID_NAVIGATION`) instead of silently
 * dropping a menu. Ordering is by document id; projection's canonical menu order does not depend
 * on row order.
 */
export function createPostgresNavigationMenuReader(db: Database): PlatformAdminNavigationReader {
  return {
    async listPublishedNavigationMenus(orgId) {
      const rows = await db
        .select({
          documentId: documents.id,
          data: documentPublications.data,
        })
        .from(documents)
        .leftJoin(
          documentPublications,
          and(
            eq(documentPublications.documentId, documents.id),
            eq(documentPublications.orgId, documents.orgId),
            eq(documentPublications.scope, "shared"),
          ),
        )
        .where(
          and(
            eq(documents.orgId, orgId),
            eq(documents.type, ADMIN_NAVIGATION_CONTENT_TYPE),
            eq(documents.status, "published"),
            eq(documents.environment, "live"),
          ),
        )
        .orderBy(asc(documents.id));
      return rows.map((row) => ({
        documentId: row.documentId,
        data: (row.data ?? {}) as Record<string, unknown>,
      }));
    },
  };
}
