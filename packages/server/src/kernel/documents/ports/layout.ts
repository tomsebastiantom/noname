import type { WriteAudit } from "@noname/auth";
import type { CursorPage } from "@noname/contracts";
import type { CursorCodec } from "../../http/pagination";
import type { DocumentDTO, DocumentEnvironment, DocumentVersionDTO } from "./common";
import type { DocumentVersionPageQuery } from "./document-version-history";

export type LayoutStatus = "draft" | "published" | "archived";

export interface LayoutFilters {
  templateName?: string;
  segment?: string;
  status?: LayoutStatus;
  /** Search template name/content ref. */
  q?: string;
}

/** Normalised layout-list filter/search; every member is part of the cursor fingerprint. */
export interface LayoutListFilter {
  templateName: string | null;
  segment: string | null;
  status: LayoutStatus | null;
  q: string | null;
}

/** Self-contained keyset position for the layout list: `[templateName, id]`. */
export type LayoutCursorPosition = readonly [string, string];

export interface LayoutListPageQuery {
  limit: number;
  position: LayoutCursorPosition | null;
}

/** Type-scoped list read for the paged Layouts admin API. */
export interface LayoutListStore {
  /**
   * At most `limit + 1` layout rows in the collection's total order (`key ASC, id ASC`), after
   * the optional keyset position. The store owns the SQL predicate/index.
   */
  listLayoutRows(
    orgId: string,
    filters: LayoutListFilter,
    page: LayoutListPageQuery,
  ): Promise<DocumentDTO[]>;
}

export interface LayoutDTO extends DocumentDTO {
  type: "layout";
}

import type { LayoutRenderAs } from "@noname/contracts";

export interface CreateLayoutInput {
  templateName: string;
  segment?: string;
  // default segment -> full spec; non-default -> override map.
  spec: Record<string, unknown>;
  baseVersion?: number | null;
  renderAs?: LayoutRenderAs;
  shellRef?: string | null;
  /** Server-owned provenance (catalogue seed / override origin). Not accepted from the public API. */
  meta?: Record<string, unknown>;
  collectionId?: string | null;
  audit?: WriteAudit;
  clientId?: string;
  clientSeq?: number;
}

export interface UpdateLayoutInput {
  spec: Record<string, unknown>;
  contentRef?: string | null;
  renderAs?: LayoutRenderAs;
  shellRef?: string | null;
  collectionId?: string | null;
}

export interface ResolvedLayout {
  templateName: string;
  segment: string;
  version: number;
  spec: Record<string, unknown>;
  contentRef: string | null;
  renderAs: LayoutRenderAs;
  shellRef: string | null;
  conflicts: string[];
}

export interface LayoutDocumentService {
  /** Deployment codec used by the HTTP list parser; lazily resolved from env, never hardcoded. */
  codec(): CursorCodec;
  create(orgId: string, input: CreateLayoutInput): Promise<LayoutDTO>;
  update(
    orgId: string,
    id: string,
    input: UpdateLayoutInput,
    options?: {
      ifMatchUpdatedAt?: string;
      audit?: WriteAudit;
      clientId?: string;
      clientSeq?: number;
      /** Debounced collaboration traffic is a transient autosave, not an explicit version. */
      recordHistory?: boolean;
    },
  ): Promise<LayoutDTO>;
  addVariant(
    orgId: string,
    templateName: string,
    segment: string,
    overrides: Record<string, unknown>,
  ): Promise<LayoutDTO>;
  publish(orgId: string, id: string, audit?: WriteAudit): Promise<LayoutDTO>;
  archive(orgId: string, id: string, audit?: WriteAudit): Promise<LayoutDTO>;
  list(
    orgId: string,
    filters: LayoutFilters,
    page: LayoutListPageQuery,
  ): Promise<CursorPage<LayoutDTO>>;
  get(orgId: string, id: string): Promise<LayoutDTO | null>;
  resolve(
    orgId: string,
    templateName: string,
    segment: string,
    options?: {
      surface?: "tenant" | "platform";
      environment?: DocumentEnvironment;
      /** Editor and signed page previews may resolve an unpublished working row; public reads may not. */
      allowUnpublished?: boolean;
    },
  ): Promise<ResolvedLayout | null>;
  listVersions(
    orgId: string,
    id: string,
    page: DocumentVersionPageQuery,
  ): Promise<CursorPage<DocumentVersionDTO>>;
  versionAt(orgId: string, id: string, at: Date): Promise<DocumentVersionDTO | null>;
}
