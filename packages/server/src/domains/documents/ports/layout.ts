import type { WriteAudit } from "@noname/auth";
import type { DocumentDTO } from "./common";
import type { DocumentEnvironment } from "./content";

export type LayoutStatus = "draft" | "published" | "archived";

export interface LayoutFilters {
  templateName?: string;
  segment?: string;
  status?: LayoutStatus;
}

export interface LayoutDTO extends DocumentDTO {
  type: "layout";
}

export type LayoutRenderAs = "standalone" | "shell" | "panel" | "editor";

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

// ---------------------------------------------------------------------------
// ASSET type — media metadata (binary lives in R2).
// ---------------------------------------------------------------------------

export interface LayoutDocumentService {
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
    filters?: { templateName?: string; segment?: string; status?: LayoutStatus },
  ): Promise<LayoutDTO[]>;
  get(orgId: string, id: string): Promise<LayoutDTO | null>;
  resolve(
    orgId: string,
    templateName: string,
    segment: string,
    options?: { surface?: "tenant" | "platform"; environment?: DocumentEnvironment },
  ): Promise<ResolvedLayout | null>;
}
