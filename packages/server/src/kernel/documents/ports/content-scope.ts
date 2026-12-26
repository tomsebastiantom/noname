/**
 * The content-scope contract other domains depend on (SRV-C-04, SRV-C-08).
 *
 * It lives in the kernel so a domain can name the **contract** without naming an adapter — the layering guard added with stage 3 fails a domain that imports
 * `documents/adapters/**`. The implementation stays beside the tables it reads.
 *
 * The two catalog reads are keyset pages, not full-list snapshots: auth's scope views and the
 * access summary order teams by `slug` and collections by `(slug, id)` with a cursor, and a
 * full-tenant read would grow with every team and folder. `slugs` narrows a page to a candidate
 * set (the slugs a Keto subject query returned); it is the caller's job to pass at most a small
 * fixed batch. Every reader returns at most `limit + 1` rows strictly after the position so the
 * service can build a page with a factual `nextCursor`.
 */
export interface ContentTeamScopeRow {
  slug: string;
  label: string;
}

export interface ContentCollectionScopeRow {
  id: string;
  slug: string;
  label: string;
  parentId: string | null;
}

/** One keyset request over `content_teams`, ordered by `slug COLLATE "C"`. */
export interface ContentTeamPageQuery {
  /** Requested page size; the reader returns at most `limit + 1` rows to prove a next page. */
  limit: number;
  /** Exclusive lower bound; null starts at the first row. */
  afterSlug: string | null;
  /** Candidate slugs to restrict the read to; omitted means the whole tenant catalog. */
  slugs?: readonly string[];
}

/** One keyset request over `content_collections`, ordered by `(slug COLLATE "C", id)`. */
export interface ContentCollectionPageQuery {
  limit: number;
  afterSlug: string | null;
  /**
   * Tie-breaker of the exclusive lower bound. Slugs are unique per org, so `null` means the
   * position is just "after this slug" (the access-summary cursor carries no collection id).
   */
  afterId?: string | null;
  /** Lowercased, trimmed label/slug search term. Matched in SQL with the same substring rule as JS. */
  q?: string | null;
  /** Candidate slugs to restrict the read to; omitted means the whole tenant catalog. */
  slugs?: readonly string[];
}

export interface ContentTeamScopePort {
  /** At most `limit + 1` teams ordered by slug, strictly after `afterSlug`. */
  listTeamsPage(orgId: string, query: ContentTeamPageQuery): Promise<ContentTeamScopeRow[]>;
  upsertTeam(orgId: string, slug: string, label: string): Promise<void>;
  deleteTeam(orgId: string, slug: string): Promise<void>;
  teamExists(orgId: string, slug: string): Promise<boolean>;
  /** At most `limit + 1` collections ordered by (slug, id), strictly after the position. */
  listCollectionsPage(
    orgId: string,
    query: ContentCollectionPageQuery,
  ): Promise<ContentCollectionScopeRow[]>;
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
