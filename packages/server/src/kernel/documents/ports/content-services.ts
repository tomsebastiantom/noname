import type { WriteAudit } from "@noname/auth";
import type { CursorPage } from "@noname/contracts";
import type { ContentTypeSchema } from "@noname/documents";
import type { CursorCodec } from "../../http/pagination";
import type { ContentEntryDTO, DocumentEnvironment, DocumentStatus } from "./common";
import type { ContentContentOpts, ContentTypeDTO } from "./content";
import type { PublishedContentCursor, PublishedContentRecord } from "./content-queries";
import type { ContentTypeListPageQuery } from "./content-type-registry";

export interface ContentPublishOptions {
  /** Explicit locale selection. Mutually exclusive with `all`. */
  locales?: string[];
  /** Publish every locale enabled in tenant settings. Mutually exclusive with `locales`. */
  all?: boolean;
  /** Publish only the entry-wide shared slice; no locale is selected or written. Mutually exclusive with `locales`/`all`. */
  shared?: boolean;
  /** The draft revision the editor reviewed. Required for tenant content entries. */
  expectedRevision?: number;
  audit?: WriteAudit;
}

export interface ContentPublishResult {
  entry: ContentEntryDTO;
  /** Locale slices written by this call, in tenant locale order (deduplicated). */
  publishedLocales: string[];
  /** Whether this call wrote the shared slice (true when the shared values had unpublished changes). */
  sharedPublished: boolean;
}

export interface ContentTypeDocumentService {
  /** Deployment codec used by the HTTP list parser; lazily resolved from env when not injected. */
  codec(): CursorCodec;
  create(orgId: string, name: string, schema: ContentTypeSchema): Promise<ContentTypeDTO>;
  list(orgId: string, page: ContentTypeListPageQuery): Promise<CursorPage<ContentTypeDTO>>;
  get(orgId: string, name: string): Promise<ContentTypeDTO | null>;
  update(orgId: string, name: string, schema: ContentTypeSchema): Promise<ContentTypeDTO>;
}

/**
 * Settings write payload. `publishableKey` is optional so unrelated writers
 * (auth, integrations, seed) never need key-awareness — omit it to leave
 * the stored key untouched.
 */

export interface ContentDocumentService {
  create(
    orgId: string,
    type: string,
    data: Record<string, unknown>,
    opts?: ContentContentOpts,
  ): Promise<ContentEntryDTO>;
  findByType(
    orgId: string,
    type: string,
    page?: { limit?: number; offset?: number; environment?: DocumentEnvironment },
  ): Promise<ContentEntryDTO[]>;
  /**
   * Standard cursor page over one content type: live full entry rows, `created_at DESC, id ASC`.
   * Internal callers that need every row keep using `findByType`; HTTP list reads use this method.
   */
  listEntriesPage(
    orgId: string,
    type: string,
    request: {
      limit: number;
      cursor: string | null;
      filter?: { field: string; value: string };
    },
  ): Promise<CursorPage<ContentEntryDTO>>;
  /** Exact number of published entries of one content type (setup-checklist existence check). */
  countPublishedByType(orgId: string, type: string): Promise<number>;
  search(orgId: string, type: string, query: string): Promise<ContentEntryDTO[]>;
  findById(orgId: string, id: string, opts?: ContentContentOpts): Promise<ContentEntryDTO | null>;
  updateById(
    orgId: string,
    type: string,
    id: string,
    data: Record<string, unknown>,
    opts?: ContentContentOpts,
  ): Promise<ContentEntryDTO>;
  deleteById(orgId: string, type: string, id: string, audit?: WriteAudit): Promise<void>;
  /** Archive content with a lifecycle op; unarchive is the generic document route (returns to draft). */
  archive(orgId: string, type: string, id: string, audit?: WriteAudit): Promise<ContentEntryDTO>;
  /**
   * Publishes a localized content entry: shared changes go live once for every published locale and
   * the selected locale slices activate atomically. Platform document types keep the historical
   * whole-row publish lifecycle (they are not localized); their `publishedLocales` is empty.
   */
  publish(
    orgId: string,
    type: string,
    id: string,
    options?: ContentPublishOptions,
  ): Promise<ContentPublishResult>;
  /** Composed records from the published projection only (never the draft). */
  listPublished(
    orgId: string,
    type: string,
    options: { locale: string; limit?: number; cursor?: PublishedContentCursor },
  ): Promise<PublishedContentRecord[]>;
  resolve(
    orgId: string,
    type: string,
    id: string,
    locale: string,
    /** Preview session: read the preview row (optionally the snapshot's copy) instead of the live one. */
    options?: {
      environment?: DocumentEnvironment;
      snapshotId?: string | null;
      /**
       * Live reads (`default`) come from published slices only. The admin editor explicitly asks
       * for `draft` to edit the working copy; preview sessions keep their snapshot/draft seam.
       */
      source?: "published" | "draft";
    },
  ): Promise<Record<string, unknown> | null>;
}

export interface CreateDocumentInput {
  orgId: string;
  /** A built-in kind or a tenant-defined content type name (e.g. `product`). */
  type: string;
  key: string;
  data: Record<string, unknown>;
  segment?: string;
  /** Defaults to `live`; `preview` is the content seam's namespace. */
  environment?: DocumentEnvironment;
  status?: DocumentStatus;
  baseVersion?: number | null;
  meta?: Record<string, unknown>;
  collectionId?: string | null;
}
