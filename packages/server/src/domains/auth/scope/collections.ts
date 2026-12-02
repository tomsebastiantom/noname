import { ValidationError } from "../../../kernel/errors/domain-error";
import type { ScopeDeps } from "./deps";
import {
  ensureCollectionExists,
  resolveParentSlug,
  revokeAllCollectionTuples,
  scopedId,
  slugOrThrow,
} from "./helpers";

export function createCollectionOps(deps: ScopeDeps) {
  return {
    async listCollections(
      orgId: string,
    ): Promise<{ id: string; slug: string; label: string; parentId: string | null }[]> {
      const rows = await deps.teams.listCollections(orgId);
      return rows.slice().sort((a, b) => a.slug.localeCompare(b.slug));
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
          subject: { type: "Collection", id: parentSlug },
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
