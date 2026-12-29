import type { ContentFieldSchema, ContentTypeSchema, FieldType } from "@noname/documents";
import type { ContentEntryRef, MediaRef } from "../refs";
import type { ContentPublicationSummary } from "./content-publication-store";

// Unified documents domain ports.
//
// `content`, `content_type`, `tenant_settings`, `layout`, `asset`, `route`
// are separate document-TYPES. They keep SEPARATE TypeScript
// DTOs/ports, separate versions, separate statuses, and separate event names —
// only the storage table is shared. A generic `DocumentStorage` implements every
// type behind one interface so the shared mechanism lives once.

export type DocumentEnvironment = "live" | "preview";

export type DocumentType =
  | "content"
  | "content_type"
  | "route"
  | "tenant_settings"
  | "asset"
  | "layout"
  | "backend-logic"
  | "auth_provider"
  | "form"
  | "form_version"
  | "notification_email"
  // The site's redirect map (F4 D7): one published document the edge reads before proxying.
  | "redirect"
  // Platform-controlled admin registry (RFC 2026-12-17): reserved admin-only definitions, never
  // tenant content, layout or public routes.
  | "admin_panel"
  | "admin_route";

export type DocumentStatus = "draft" | "published" | "archived";

/**
 * What a document's live content was at one instant (SRV-CX-03).
 *
 * A snapshot, not a reference: the row keeps changing, this does not.
 */
export interface DocumentVersionDTO {
  id: string;
  orgId: string;
  documentId: string;
  type: string;
  key: string;
  segment: string;
  environment: string;
  /** The document's optimistic-concurrency version when this copy went live. */
  version: number;
  data: Record<string, unknown>;
  meta: Record<string, unknown>;
  publishedAt: Date;
  publishedBy: string | null;
}

export interface DocumentDTO {
  id: string;
  orgId: string;
  type: string;
  key: string;
  version: number;
  /** Monotonic draft revision; every draft write bumps it. Present on rows read from a real store. */
  revision?: number;
  /** Which shape of `data` this row was written against (DOC-01). Not `version`, which is optimistic concurrency. */
  schemaVersion: number;
  segment: string;
  /** `live` or `preview` (PREVIEW-IMPLEMENTATION-PLAN P0). Reads default to `live`. */
  environment: DocumentEnvironment;
  /** The preview changeset this row was published into; null for live rows and drafts. */
  snapshotId: string | null;
  status: DocumentStatus;
  // Layout variant lineage (version of default this overrides was based on).
  // Null for content / layout default.
  baseVersion: number | null;
  data: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** Per-locale publication state, attached by the content service for admin reads. */
  publication?: ContentPublicationSummary;
  collectionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Append-only edit log row (`document_ops`). */

export interface DocumentOpDTO {
  id: string;
  orgId: string;
  documentId: string;
  serverVersion: number;
  operation: string;
  actorType: string;
  actorId: string;
  onBehalfOf: string | null;
  taskId: string | null;
  clientId: string | null;
  clientSeq: number | null;
  payload: Record<string, unknown> | null;
  documentRevision: number | null;
  sourceRevision: number | null;
  changes: Array<{ field: string; before: unknown; after: unknown }>;
  createdAt: Date;
}

export interface ResourceOwnerDTO {
  type: "user" | "team";
  id: string;
}

export interface DocumentLifecycleDTO {
  owner: ResourceOwnerDTO | null;
  archived: boolean;
  usage: {
    signal: "publication" | "unavailable";
    windowDays: number;
    count: number;
    lastUsedAt: Date | null;
  };
  stale: {
    isStale: boolean;
    reasons: Array<
      "owner_missing" | "unused_for_period" | "never_published" | "not_updated_for_period"
    >;
  };
}

export type ContentEntryDTO = DocumentDTO;

// ---------------------------------------------------------------------------
// CONTENT TYPE SCHEMA — schema-first content modeling (@noname/documents).
// ---------------------------------------------------------------------------

export type { ContentFieldSchema, ContentTypeSchema, FieldType };
/** @deprecated Use ContentFieldSchema from @noname/documents */

export type FieldDefinition = ContentFieldSchema;

export type { ContentEntryRef, MediaRef };
