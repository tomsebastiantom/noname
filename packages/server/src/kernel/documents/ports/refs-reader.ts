import type { ContentSnapshotStore } from "./content-snapshot-store";
import type { ContentTypeRegistry } from "./content-type-registry";
import type { DocumentRowStore } from "./document-row-store";

/**
 * What reference resolution reads (SRV-CX-02 increment 6).
 *
 * This is **not a tenth store** — the partition rule is that every method belongs to exactly one aggregate, and these three already do:
 * `findDocumentsByIds` is the row store's, `findSnapshotDocuments` the snapshot store's, `findContentTypeByName` the content-type registry's.
 *
 * It is a **read view across three aggregates**, which is what reference resolution actually is: given a set of ids, load the rows, and for each row ask its type's schema
 * how to label it. Consumers that only resolve refs used to demand the 34-method composite for these three calls, which is how a wide interface spreads — increment 5
 * found three such consumers and could not narrow them until this existed.
 *
 * Being a `Pick` rather than an interface is deliberate: a consumer typed against `RefsReader` can only read, cannot widen by accident, and adding a fourth read means
 * editing this file and its partition test rather than silently satisfying a new need.
 */
export type RefsReader = Pick<DocumentRowStore, "findDocumentsByIds"> &
  Pick<ContentSnapshotStore, "findSnapshotDocuments"> &
  Pick<ContentTypeRegistry, "findContentTypeByName">;

/** The three members, named so a test can assert this view did not grow or drift from its owners. */
export const REFS_READER_MEMBERS = [
  "findDocumentsByIds",
  "findSnapshotDocuments",
  "findContentTypeByName",
] as const satisfies readonly (keyof RefsReader)[];
