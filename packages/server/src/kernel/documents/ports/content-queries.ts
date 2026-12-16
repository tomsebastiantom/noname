import type { DocumentEnvironment, DocumentStatus } from "./common";
import type { PublicContentSearchField } from "./content";

export interface DocumentFilters {
  type?: string;
  segment?: string;
  environment?: DocumentEnvironment;
  status?: DocumentStatus;
  key?: string;
  collectionId?: string;
  limit?: number;
  offset?: number;
}

export interface PublishedContentFilters {
  orgId: string;
  type: string;
  collectionId?: string;
  locale: string;
  defaultLocale: string;
  query?: string;
  searchFields: PublicContentSearchField[];
  /** Every field to compose into each returned record: localizable from published locale/default slices, shared from the shared slice. */
  fields: Array<{ key: string; isLocalizable: boolean }>;
  limit: number;
  offset: number;
}

/** One publicly readable content record, composed from published slices only. */
export interface PublishedContentRecord {
  id: string;
  data: Record<string, unknown>;
}

/** A preview changeset: the group a publish-to-preview writes and promote copies to live. */
