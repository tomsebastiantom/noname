import type { WriteAudit } from "@noname/auth";
import type { ContentTypeSchema } from "@noname/documents";
import type { ContentEntryDTO, DocumentEnvironment, DocumentStatus } from "./common";
import type { ContentContentOpts, ContentTypeDTO } from "./content";

export interface ContentTypeDocumentService {
  create(orgId: string, name: string, schema: ContentTypeSchema): Promise<ContentTypeDTO>;
  list(orgId: string): Promise<ContentTypeDTO[]>;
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
    page?: { limit?: number; offset?: number },
  ): Promise<ContentEntryDTO[]>;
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
  publish(orgId: string, type: string, id: string, audit?: WriteAudit): Promise<ContentEntryDTO>;
  resolve(
    orgId: string,
    type: string,
    id: string,
    locale: string,
    /** Preview session: read the preview row (optionally the snapshot's copy) instead of the live one. */
    options?: { environment?: DocumentEnvironment; snapshotId?: string | null },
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
