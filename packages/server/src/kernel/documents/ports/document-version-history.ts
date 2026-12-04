import type { DocumentVersionDTO } from "./common";

/**
 * What was live, when (`document_versions`, SRV-CX-03).
 *
 * History is append-only and written by every publish, i.e. by *all* document types, so it is not a
 * layout or content concern even though only the layout surface reads it today. It is its own
 * aggregate: an immutable log keyed by (org, document).
 */
export interface DocumentVersionHistory {
  /**
   * What was live, when (SRV-CX-03).
   *
   * Every publish appends a version, so this is the history of a document's live content — the question "what was visitors' experience at T" is answered from stored data
   * rather than from the current row.
   */
  listVersions(orgId: string, documentId: string): Promise<DocumentVersionDTO[]>;
  /** The version that was live at a given instant, or null if the document had not been published yet. */
  versionAt(orgId: string, documentId: string, at: Date): Promise<DocumentVersionDTO | null>;
}
