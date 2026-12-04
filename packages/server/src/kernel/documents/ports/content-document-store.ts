import type { DocumentDTO } from "./common";
import type { PublishedContentFilters } from "./content-queries";

/**
 * The content catalog's own reads over the `content` documents.
 *
 * Deliberately small: content documents are *written* through the shared `DocumentRowStore` (the
 * row is polymorphic), so what is content-specific is how the catalogue is read — the storefront
 * projection, and the `meta.searchText` search behind the admin list. That is what belongs to the
 * content aggregate, and it is the whole of it.
 */
export interface ContentDocumentStore {
  listPublishedContent(filters: PublishedContentFilters): Promise<DocumentDTO[]>;
}
