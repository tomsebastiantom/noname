import type { DocumentDTO, DocumentEnvironment } from "./common";
import type { DocumentFilters } from "./content-queries";
import type { CreateDocumentInput } from "./content-services";
import type { DocumentOpWrite } from "./document-op-log";
import type { DocumentLifecycleDTO, ResourceOwnerDTO } from "./common";

/**
 * The narrow row the scope summary needs from a document: identity, key (the displayed slug when
 * there is no plain-string title) and the plain-string title, if any. Localized title maps are
 * deliberately not resolved here — the scope read has no tenant locale and must not guess one.
 */
export interface DocumentPageRow {
  id: string;
  key: string;
  title: string | null;
}

/** One keyset request over the caller's candidate document ids, ordered by `(key COLLATE "C", id)`. */
export interface DocumentPageQuery {
  /** Requested page size; the reader returns at most `limit + 1` rows to prove a next page. */
  limit: number;
  /** Exclusive key lower bound; both fields are null to start at the first row. */
  afterKey: string | null;
  /** Tie-breaker of the exclusive lower bound; must be supplied together with `afterKey`. */
  afterId: string | null;
}

/**
 * The shared document row (`documents`), every document type behind one table.
 *
 * This is the one interface no single aggregate owns — and that is the finding, not an
 * oversight: `content`, `layout`, `route`, `asset` and the forms' own type are all
 * written through these ten methods, because the row is polymorphic and the lifecycle (create /
 * find / list / update / publish / archive / delete) is identical for all of them. Duplicating
 * these ten into each type-scoped interface would fake a partition that the schema does not have,
 * so they stay here, named after what they store: a document row.
 *
 * `DocumentStorage` composes this with the type-scoped reads, which is why the type-scoped
 * services can eventually take `LayoutDocumentStore & DocumentRowStore` and drop the rest.
 */
export interface DocumentRowStore {
  /**
   * Creates a document. With `announce`, the event is written in the **same transaction**; the builder receives the inserted row, which is the only way a payload that
   * needs the row's id can be expressed (SRV-C-03).
   */
  createDocument(
    input: CreateDocumentInput,
    announce?: (row: DocumentDTO) => { topic: string; payload: Record<string, unknown> },
    op?: DocumentOpWrite,
  ): Promise<DocumentDTO>;
  listDocuments(orgId: string, filters?: DocumentFilters): Promise<DocumentDTO[]>;
  /**
   * Exact row count under the same filters as `listDocuments`, ignoring paging.
   *
   * A first-page `.some(...)` is not an existence check once there are more rows than the page; the setup checklist
   * and admin overview ask for the count instead.
   */
  countDocuments(
    orgId: string,
    filters?: Omit<DocumentFilters, "limit" | "offset">,
  ): Promise<number>;
  findDocument(
    orgId: string,
    type: string,
    key: string,
    segment?: string,
    /** Defaults to `live`: a preview document must never be returned to a live read. */
    environment?: DocumentEnvironment,
  ): Promise<DocumentDTO | null>;
  /**
   * Document identity is `(orgId, id)`.
   *
   * Every read/write below takes `orgId` so the tenant boundary is enforced in
   * SQL: a document belonging to another org is indistinguishable from a missing
   * one. Previously these took only `id`, which meant tenancy held only by
   * convention — each of ~30 call sites had to remember to re-check `orgId`, and
   * two of them did not.
   */
  findDocumentById(orgId: string, id: string): Promise<DocumentDTO | null>;
  /** Batch form of `findDocumentById`: one query for a page of references (the ref resolver uses it). */
  findDocumentsByIds(orgId: string, ids: string[]): Promise<DocumentDTO[]>;
  /**
   * Capped, candidated keyset read for a scope summary: only live rows of this org whose id is in
   * `ids`, strictly after `(afterKey, afterId)`, ordered by `(key COLLATE "C", id)`, at most
   * `limit + 1` rows. Returns just `id`, `key` and the plain-string `data.title` (narrow projection),
   * so a summary page pays neither the whole-row transfer nor the uncapped grant-set lookup.
   */
  findDocumentsPage(
    orgId: string,
    ids: readonly string[],
    page: DocumentPageQuery,
  ): Promise<DocumentPageRow[]>;
  /** With `announce`, the event commits with the update (SRV-C-03). */
  updateDocument(
    orgId: string,
    id: string,
    data: Record<string, unknown>,
    meta?: Record<string, unknown>,
    collectionId?: string | null,
    announce?: { topic: string; payload: Record<string, unknown> },
    op?: DocumentOpWrite,
  ): Promise<DocumentDTO>;
  /**
   * Publishes a document. When `announce` is given, the announcement is written **in the same transaction** as the status flip (SRV-C-03) and the relay publishes it;
   * without it the caller keeps announcing inline, which is how the other publish paths still work.
   */
  publishDocument(
    orgId: string,
    id: string,
    announce?: { topic: string; payload: Record<string, unknown> },
    op?: DocumentOpWrite,
  ): Promise<DocumentDTO>;
  /**
   * Archives a document. With `announce`, the event is written **in the same transaction** as the status flip (SRV-C-03); without it the caller announces inline as before.
   */
  archiveDocument(
    orgId: string,
    id: string,
    announce?: { topic: string; payload: Record<string, unknown> },
    op?: DocumentOpWrite,
  ): Promise<DocumentDTO>;
  /** Archive -> draft only; the caller publishes again explicitly to serve. */
  unarchiveDocument(
    orgId: string,
    id: string,
    op: DocumentOpWrite,
    announce?: { topic: string; payload: Record<string, unknown> },
  ): Promise<DocumentDTO>;
  /** Explicit owner transfer/clear, with the history operation in the same transaction. */
  changeDocumentOwner(
    orgId: string,
    id: string,
    owner: ResourceOwnerDTO | null,
    op: DocumentOpWrite,
  ): Promise<void>;
  getDocumentLifecycle(orgId: string, id: string, now: Date): Promise<DocumentLifecycleDTO | null>;
  deleteDocument(orgId: string, id: string): Promise<void>;
  /**
   * Reverse-reference lookup: rows of **any** type whose `data` mentions `needle`.
   *
   * Cross-type by nature — a layout may embed a content ref, a page may embed both — so it cannot
   * belong to a type-scoped store without that store reaching into its siblings' rows.
   */
  /**
   * Candidate documents whose data mentions `needle`, ordered by id ascending, starting at
   * `fromId` (inclusive) when supplied. At most `limit` rows; reference hits within a row are
   * derived by the caller, which owns cursor pagination over `(documentId, fieldPath)`.
   */
  findDocumentsWithDataMentioning(
    orgId: string,
    needle: string,
    page: { limit: number; fromId: string | null },
  ): Promise<DocumentDTO[]>;
  findDocumentsBySearchText(orgId: string, type: string, query: string): Promise<DocumentDTO[]>;
}
