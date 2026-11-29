import type { WriteAudit } from "@noname/auth";
import type { ContentTypeSchema } from "@noname/documents";

export interface ContentTypeDTO {
  id: string;
  orgId: string;
  name: string;
  schema: ContentTypeSchema;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// TENANT SETTINGS — per-tenant locale + SEO + integrations config.
// ---------------------------------------------------------------------------

export interface ContentValidator {
  validate(
    schema: ContentTypeSchema | null,
    data: unknown,
    tenantLocales: string[],
    targetLocale?: string,
  ): { valid: boolean; errors?: string[] };
}

// ---------------------------------------------------------------------------
// LAYOUT type — json-render templates with per-segment variants.
// ---------------------------------------------------------------------------

export type DocumentEnvironment = "live" | "preview";

export interface PublicContentSearchField {
  key: string;
  isLocalizable: boolean;
}

export interface ContentSnapshotDTO {
  id: string;
  orgId: string;
  label: string;
  state: "open" | "promoted" | "discarded";
  createdBy: string;
  createdAt: Date;
  promotedAt: Date | null;
}

export interface ContentContentOpts {
  locale?: string;
  role?: string;
  audit?: WriteAudit;
  clientId?: string;
  clientSeq?: number;
}
