import type { ContentFieldSchema } from "@noname/documents";
import type { DocumentStatus } from "./common";
import type { DocumentOpWrite } from "./document-op-log";

/**
 * Localized publication model for authored content entries.
 *
 * The editable draft stays on the `documents` row (`data`); the live projection lives in
 * `document_publications` as one shared slice plus one slice per published locale. The types in
 * this file are the single vocabulary shared by the service, the Postgres adapter and the
 * contract-shaped DTOs.
 */

export type LocalePublicationState =
  "never_published" | "published" | "draft_changes" | "disabled" | "invalid";

/** What an editor needs to know about one locale of one entry. */
export interface ContentLocalePublication {
  locale: string;
  /** Whether the tenant currently enables this locale. A disabled locale can never be newly published. */
  enabled: boolean;
  state: LocalePublicationState;
  published: boolean;
  /** Localized draft values differ from the published locale slice. */
  hasDraftChanges: boolean;
  /** Whether a publish request for just this locale would pass validation right now. */
  canPublish: boolean;
  changedFields: string[];
  /** Required localizable fields with no draft value for this locale. */
  missingRequiredFields: string[];
  /** Localized value errors (the draft validator runs over all locales at save time; this is per-locale). */
  errors: string[];
  publishedAt: string | null;
  /** The draft revision this locale slice was published from (`null` when never published). */
  publishedRevision: number | null;
}

/** Shared / non-localizable values are one entry-wide slice; a publish changes them for every locale. */
export interface ContentSharedPublication {
  published: boolean;
  hasDraftChanges: boolean;
  changedFields: string[];
  missingRequiredFields: string[];
  errors: string[];
  publishedAt: string | null;
  publishedRevision: number | null;
}

export interface ContentPublicationSummary {
  defaultLocale: string;
  /** The draft revision the states were computed from. */
  revision: number;
  locales: ContentLocalePublication[];
  shared: ContentSharedPublication;
}

/** One persisted published slice. */
export interface ContentPublicationSlice {
  documentId: string;
  scope: "shared" | "locale";
  /** Empty string for the shared slice. */
  locale: string;
  data: Record<string, unknown>;
  sourceVersion: number;
  publishedAt: Date;
  publishedBy: string | null;
}

export interface ContentPublicationWrite {
  orgId: string;
  documentId: string;
  /** The tenant content type (`documents.type`) — the publish only succeeds for that type. */
  documentType: string;
  /** The draft revision the editor reviewed. A newer draft makes this publish stale. */
  expectedRevision: number;
  shared: Record<string, unknown>;
  locales: Array<{ locale: string; data: Record<string, unknown> }>;
  actorId?: string | null;
  /** The publish operation joins the publication transaction. */
  op?: DocumentOpWrite;
  now?: Date;
}

export interface ContentPublicationStore {
  /** All published slices for the given entries (empty array when nothing was ever published). */
  listContentPublications(orgId: string, documentIds: string[]): Promise<ContentPublicationSlice[]>;
  /**
   * How many live published content entries currently have a published slice for `locale`.
   * Optional because fakes that only exercise publishing do not need it; the locale-settings read
   * reports zero usage when a store does not implement it.
   */
  countPublishedContentByLocale?(orgId: string, locale: string): Promise<number>;
  /**
   * Atomically publishes the shared slice and the selected locale slices.
   *
   * Implementations MUST refuse (`ConflictError`) when the stored draft revision no longer
   * equals `expectedRevision`, and must update the entry-level status to `published` in the same
   * transaction. Slices for locales that were not selected are left untouched.
   */
  publishContentLocales(input: ContentPublicationWrite): Promise<{
    slices: ContentPublicationSlice[];
    revision: number;
    status: DocumentStatus;
  }>;
}

/** A field list used to split a draft's field values into the shared and localized slices. */
export type ContentPublicationField = Pick<
  ContentFieldSchema,
  "key" | "isLocalizable" | "required" | "type"
>;
