import type {
  DocumentDTO,
  DocumentEnvironment,
  DocumentType,
} from "../../../kernel/documents/ports";
import type { documents } from "../schema";

/** One `documents` row as read by Drizzle; the one mapper every document-family adapter shares. */
export type DocumentRow = typeof documents.$inferSelect;

/** Row → shared DTO. Unknown reserved types stay visible as strings so a new family cannot break old reads. */
export function mapDocumentRow(row: DocumentRow): DocumentDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    type: row.type as DocumentType,
    key: row.key,
    version: row.version,
    revision: row.revision,
    schemaVersion: row.schemaVersion,
    segment: row.segment,
    environment: row.environment as DocumentEnvironment,
    snapshotId: row.snapshotId ?? null,
    status: row.status,
    baseVersion: row.baseVersion ?? null,
    data: (row.data ?? {}) as Record<string, unknown>,
    meta: (row.meta ?? {}) as Record<string, unknown>,
    collectionId: row.collectionId ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
