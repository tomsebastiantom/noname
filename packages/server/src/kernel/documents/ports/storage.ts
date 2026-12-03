import type { WriteAudit } from "@noname/auth";
import type { ContentTypeSchema } from "@noname/documents";
import type { DocumentOpPayload } from "../document-op-payload";
import type { DocumentDTO, DocumentEnvironment, DocumentOpDTO, DocumentVersionDTO } from "./common";
import type { ContentSnapshotDTO, ContentTypeDTO } from "./content";
import type { DocumentFilters, PublishedContentFilters } from "./content-queries";
import type { CreateDocumentInput } from "./content-services";
import type { TenantSettingsDTO } from "./tenant";
import type { TenantSettingsUpsert } from "./tenant-service";

export interface DocumentStorage {
  // content type schema registry
  createContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;
  findContentTypes(orgId: string): Promise<ContentTypeDTO[]>;
  findContentTypeByName(orgId: string, name: string): Promise<ContentTypeDTO | null>;
  updateContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;

  // tenant settings
  getTenantSettings(orgId: string): Promise<TenantSettingsDTO | null>;
  findOrgIdByStoreSlug(slug: string): Promise<string | null>;
  findOrgIdByOAuthConnectionId(connectionId: string): Promise<string | null>;
  upsertTenantSettings(orgId: string, data: TenantSettingsUpsert): Promise<TenantSettingsDTO>;

  // generic document CRUD (unified table)
  /**
   * Creates a document. With `announce`, the event is written in the **same transaction**; the builder receives the inserted row, which is the only way a payload that
   * needs the row's id can be expressed (SRV-C-03).
   */
  createDocument(
    input: CreateDocumentInput,
    announce?: (row: DocumentDTO) => { topic: string; payload: Record<string, unknown> },
  ): Promise<DocumentDTO>;
  listDocuments(orgId: string, filters?: DocumentFilters): Promise<DocumentDTO[]>;
  listPublishedContent(filters: PublishedContentFilters): Promise<DocumentDTO[]>;
  // preview changesets (PREVIEW-IMPLEMENTATION-PLAN P0)
  createSnapshot(orgId: string, label: string, createdBy: string): Promise<ContentSnapshotDTO>;
  getSnapshot(orgId: string, id: string): Promise<ContentSnapshotDTO | null>;
  listSnapshots(orgId: string): Promise<ContentSnapshotDTO[]>;
  /**
   * Copy the given documents into `preview` under one snapshot. The drafts are **not** mutated.
   * Archives any previously published preview sibling of the same (type, key, segment).
   */
  publishToPreview(
    orgId: string,
    snapshotId: string,
    documentIds: string[],
  ): Promise<{ published: number }>;
  /** Copy the snapshot's documents to live in one transaction, then mark it promoted. */
  promoteSnapshot(orgId: string, snapshotId: string): Promise<{ promoted: number }>;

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
   * The snapshot's copy of a document, matched by identity rather than id: a preview publish creates
   * a new preview row, so a reference stored as a live id must be mapped through (type, key, segment).
   */
  findSnapshotDocument(
    orgId: string,
    snapshotId: string,
    type: string,
    key: string,
    segment: string,
  ): Promise<DocumentDTO | null>;
  /** Batch form of `findSnapshotDocument`, matched by identity; refs the snapshot lacks are absent. */
  findSnapshotDocuments(
    orgId: string,
    snapshotId: string,
    refs: ReadonlyArray<{ type: string; key: string; segment: string }>,
  ): Promise<DocumentDTO[]>;
  /** With `announce`, the event commits with the update (SRV-C-03). */
  updateDocument(
    orgId: string,
    id: string,
    data: Record<string, unknown>,
    meta?: Record<string, unknown>,
    collectionId?: string | null,
    announce?: { topic: string; payload: Record<string, unknown> },
  ): Promise<DocumentDTO>;
  findCollectionSlug(orgId: string, collectionId: string): Promise<string | null>;
  findCollectionIdBySlug(orgId: string, slug: string): Promise<string | null>;
  /**
   * Publishes a document. When `announce` is given, the announcement is written **in the same transaction** as the status flip (SRV-C-03) and the relay publishes it;
   * without it the caller keeps announcing inline, which is how the other publish paths still work.
   */
  publishDocument(
    orgId: string,
    id: string,
    announce?: { topic: string; payload: Record<string, unknown> },
  ): Promise<DocumentDTO>;
  /**
   * Archives a document. With `announce`, the event is written **in the same transaction** as the status flip (SRV-C-03); without it the caller announces inline as before.
   */
  archiveDocument(
    orgId: string,
    id: string,
    announce?: { topic: string; payload: Record<string, unknown> },
  ): Promise<DocumentDTO>;
  deleteDocument(orgId: string, id: string): Promise<void>;
  /**
   * What was live, when (SRV-CX-03).
   *
   * Every publish appends a version, so this is the history of a document's live content — the question "what was visitors' experience at T" is answered from stored data
   * rather than from the current row.
   */
  listVersions(orgId: string, documentId: string): Promise<DocumentVersionDTO[]>;
  /** The version that was live at a given instant, or null if the document had not been published yet. */
  versionAt(orgId: string, documentId: string, at: Date): Promise<DocumentVersionDTO | null>;
  findAssetByHash(orgId: string, hash: string): Promise<DocumentDTO | null>;
  findDocumentsWithDataMentioning(orgId: string, needle: string): Promise<DocumentDTO[]>;
  findDocumentsBySearchText(orgId: string, type: string, query: string): Promise<DocumentDTO[]>;
  recordDocumentOp(input: {
    orgId: string;
    documentId: string;
    operation: string;
    audit: WriteAudit;
    /** The op payload the domain builds; the adapter stores it verbatim. */
    payload?: DocumentOpPayload;
    clientId?: string;
    clientSeq?: number;
  }): Promise<{ serverVersion: number } | null>;
  listDocumentOps(input: {
    orgId: string;
    documentId: string;
    fromVersion?: number;
    limit?: number;
  }): Promise<DocumentOpDTO[]>;
}
