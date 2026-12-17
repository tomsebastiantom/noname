import type { ContentTypeSchema } from "@noname/documents";
import type { ContentTypeDTO } from "./content";

/** Stable cursor collection kind for the tenant content-type list. */
export const CONTENT_TYPES_CURSOR_KIND = "documents.content-types";
/** Self-contained keyset position: unique `(name, id)` in `name ASC, id ASC` order. */
export type ContentTypeCursorPosition = readonly [name: string, id: string];
export interface ContentTypeListPageRequest {
  limit: number;
  position: ContentTypeCursorPosition | null;
}

/**
 * The content-type schema registry (`document_types`).
 *
 * A tenant's content models — one named schema each — are an aggregate of their own: the
 * modeler writes them, and every writer/validator reads them, but owning a *schema* is not
 * owning a content document. Four methods, no document rows.
 *
 * (SRV-CX-02, increment 1: carved out of the 34-method `DocumentStorage`, which remains the
 * composite so no call site changes yet.)
 */
export interface ContentTypeRegistry {
  createContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;
  /** Keyset page ordered `name ASC, id ASC`; returns at most `limit + 1` rows. */
  findContentTypes(orgId: string, page: ContentTypeListPageRequest): Promise<ContentTypeDTO[]>;
  findContentTypeByName(orgId: string, name: string): Promise<ContentTypeDTO | null>;
  updateContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;
}
