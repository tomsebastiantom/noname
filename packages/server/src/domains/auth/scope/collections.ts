import type { CursorPage } from "@noname/contracts";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../../kernel/http/pagination";
import {
  AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
  authScopeCatalogFingerprint,
  normalizeAuthListSearch,
} from "../pagination";
import type { AuthCollectionPageWindow } from "../ports";
import type { ScopeDeps } from "./deps";
import {
  ensureCollectionExists,
  resolveParentSlug,
  revokeAllCollectionTuples,
  scopedId,
  slugOrThrow,
} from "./helpers";

export function createCollectionOps(deps: ScopeDeps, cursorCodec: CursorCodec) {
  return {
    async listCollectionsPage(
      orgId: string,
      page: AuthCollectionPageWindow,
    ): Promise<CursorPage<{ id: string; slug: string; label: string; parentId: string | null }>> {
      const q = normalizeAuthListSearch(page.q);
      const rows = await deps.teams.listCollectionsPage(orgId, {
        limit: page.limit,
        afterSlug: page.position?.[0] ?? null,
        afterId: page.position?.[1] ?? null,
        ...(q ? { q } : {}),
      });
      // The adapter evaluates search and the (slug, id) keyset in SQL with the cursor's C collation.
      return pageFromRows(rows.slice(0, page.limit + 1), page.limit, (row) => [row.slug, row.id], {
        codec: cursorCodec,
        kind: AUTH_SCOPE_COLLECTIONS_CURSOR_KIND,
        fingerprint: authScopeCatalogFingerprint("collections", q || null),
      });
    },

    async createCollection(
      orgId: string,
      slug: string,
      label: string,
      parentId?: string | null,
    ): Promise<void> {
      const normalized = slugOrThrow(slug, "slug");
      const trimmedLabel = label.trim() || normalized;
      let parentSlug: string | null = null;
      if (parentId) {
        parentSlug = await resolveParentSlug(deps.teams, orgId, parentId);
      }
      await deps.teams.upsertCollection({
        orgId,
        slug: normalized,
        label: trimmedLabel,
        parentId: parentId ?? null,
      });
      if (parentSlug) {
        await deps.tupleWriter.grant({
          namespace: "Collection",
          objectId: scopedId(orgId, normalized),
          relation: "parents",
          subject: { type: "Collection", id: scopedId(orgId, parentSlug) },
        });
      }
    },

    async deleteCollection(orgId: string, slug: string): Promise<void> {
      const collectionSlug = slugOrThrow(slug, "collection");
      const row = await ensureCollectionExists(deps.teams, orgId, collectionSlug);
      const childCount = await deps.teams.countChildCollections(orgId, row.id);
      if (childCount > 0) {
        throw new ValidationError("slug", "Folder has subfolders; delete or move them first");
      }
      await revokeAllCollectionTuples(deps.tupleReader, deps.tupleWriter, orgId, collectionSlug);
      await deps.teams.detachDocumentsFromCollection(row.id);
      await deps.teams.deleteCollection(orgId, collectionSlug);
    },
  };
}
