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
  limit: number;
  offset: number;
}

/** A preview changeset: the group a publish-to-preview writes and promote copies to live. */
