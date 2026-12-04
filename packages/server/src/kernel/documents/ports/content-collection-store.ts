/**
 * Content collections (`content_collections`) — the folder a content document is filed into.
 *
 * A collection is its own row and its own identity, and every consumer that shows a document's
 * breadcrumb needs to turn `collectionId` into a slug or back without touching a document at all.
 * That is why these two methods are not part of `ContentDocumentStore`: the layout builder, the
 * collab access checks and the write guard only ever need this.
 */
export interface ContentCollectionStore {
  findCollectionSlug(orgId: string, collectionId: string): Promise<string | null>;
  findCollectionIdBySlug(orgId: string, slug: string): Promise<string | null>;
}
