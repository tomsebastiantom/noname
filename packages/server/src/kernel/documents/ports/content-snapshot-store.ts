import type { DocumentDTO } from "./common";
import type { ContentSnapshotDTO } from "./content";

/**
 * Preview changesets (`content_snapshots`) and the reads that are scoped to one.
 *
 * A snapshot is the aggregate: it groups the preview copies a changeset published, it is promoted
 * as a unit, and it owns the "which row is this ref, in this snapshot" mapping. The two
 * snapshot-scoped document reads therefore belong here rather than to a document store — they are
 * meaningless without a snapshot id and must never leak a preview row to a live read.
 */
export interface ContentSnapshotStore {
  createSnapshot(orgId: string, label: string, createdBy: string): Promise<ContentSnapshotDTO>;
  getSnapshot(orgId: string, id: string): Promise<ContentSnapshotDTO | null>;
  listSnapshots(orgId: string): Promise<ContentSnapshotDTO[]>;
  /**
   * Copy the given documents into `preview` under one snapshot. The drafts are **not** mutated.
   * Archives any previously published preview sibling of the same (type, key, segment).
   */
  publishToPreview(
    orgId: string,
    snapshotId: string,
    documentIds: string[],
  ): Promise<{ published: number }>;
  /** Copy the snapshot's documents to live in one transaction, then mark it promoted. */
  promoteSnapshot(orgId: string, snapshotId: string): Promise<{ promoted: number }>;
  /**
   * The snapshot's copy of a document, matched by identity rather than id: a preview publish creates
   * a new preview row, so a reference stored as a live id must be mapped through (type, key, segment).
   */
  findSnapshotDocument(
    orgId: string,
    snapshotId: string,
    type: string,
    key: string,
    segment: string,
  ): Promise<DocumentDTO | null>;
  /** Batch form of `findSnapshotDocument`, matched by identity; refs the snapshot lacks are absent. */
  findSnapshotDocuments(
    orgId: string,
    snapshotId: string,
    refs: ReadonlyArray<{ type: string; key: string; segment: string }>,
  ): Promise<DocumentDTO[]>;
}
