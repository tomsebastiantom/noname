/**
 * The content-scope contract other domains depend on (SRV-C-04, SRV-C-08).
 *
 * It lives in the kernel so a domain can name the **contract** without naming an adapter — the layering guard added with stage 3 fails a domain that imports
 * `documents/adapters/**`. The implementation stays beside the tables it reads.
 */
export interface ContentTeamScopePort {
  listTeams(orgId: string): Promise<{ slug: string; label: string }[]>;
  upsertTeam(orgId: string, slug: string, label: string): Promise<void>;
  deleteTeam(orgId: string, slug: string): Promise<void>;
  teamExists(orgId: string, slug: string): Promise<boolean>;
  /** Collections for an org, slug + label + id — what the binding views need to enumerate them. */
  listCollections(
    orgId: string,
  ): Promise<{ id: string; slug: string; label: string; parentId: string | null }[]>;
  /** The slug of a collection by id, for callers that hold an id (a create form's parent selection). */
  collectionSlugById(orgId: string, id: string): Promise<string | null>;
  /** The id of a collection by slug, for callers that hold a slug and need to touch its documents. */
  collectionIdBySlug(orgId: string, slug: string): Promise<string | null>;
  /** Create-or-relabel a collection; the parent is set on insert only, matching the previous upsert. */
  upsertCollection(input: {
    orgId: string;
    slug: string;
    label: string;
    parentId: string | null;
  }): Promise<void>;
  /** How many collections sit under this one — the guard that refuses deleting a folder with subfolders. */
  countChildCollections(orgId: string, parentId: string): Promise<number>;
  /** Detaches every document from a collection before the collection is removed, so no row points at a dead folder. */
  detachDocumentsFromCollection(collectionId: string): Promise<void>;
  deleteCollection(orgId: string, slug: string): Promise<void>;
}
