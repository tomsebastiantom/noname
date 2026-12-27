import type { AssetDocumentStore } from "./asset-document-store";
import type { ContentCollectionStore } from "./content-collection-store";
import type { ContentDocumentStore } from "./content-document-store";
import type { ContentEntryListStore } from "./content-entry-list";
import type { ContentPublicationStore } from "./content-publication-store";
import type { ContentSnapshotStore } from "./content-snapshot-store";
import type { ContentTypeRegistry } from "./content-type-registry";
import type { DocumentOpLog } from "./document-op-log";
import type { DocumentRowStore } from "./document-row-store";
import type { DocumentVersionHistory } from "./document-version-history";
import type { LayoutListStore } from "./layout";
import type { RouteDocumentStore } from "./routes";
import type { TenantSettingsStore } from "./tenant-settings-store";

/**
 * The document storage the server composes today: every aggregate-scoped store at once.
 *
 * ## Why `extends` and not an intersection
 *
 * `interface DocumentStorage extends A, B, …` is the composition, and the choice is deliberate:
 *
 * - `DocumentStorage` stays a *named interface*, so the ~54 existing call sites keep meaning what
 *   they meant (`storage: DocumentStorage`, `Pick<DocumentStorage, "findDocumentById">`,
 *   `as unknown as DocumentStorage`), and a future narrowing (`assets.service` taking
 *   `AssetDocumentStore & DocumentRowStore`) is a local edit, not a rename.
 * - An intersection (`type DocumentStorage = A & B & …`) would satisfy the same assignability
 *   rules, but it is anonymous, cannot be augmented, and produces intersections in every error
 *   message instead of the name of the interface that owns the method.
 * - Composition by `extends` also makes "no method landed twice" visible at the declaration:
 *   TypeScript rejects two base interfaces that declare the same member with incompatible
 *   signatures, and `domains/documents/adapters/postgres.partition.test.ts` — the ledger of which
 *   store owns which method — rejects a duplicate entirely.
 *
 * ## Why it is still 34 methods
 *
 * That is the point of this increment: `DocumentStorage` is the *composite*, not the design. The
 * design is the nine interfaces above, each named after what it stores. Consumers move onto the
 * narrow one aggregate at a time; only when the last consumer has moved does this composite lose
 * its members. Nothing may be *added* here: a new storage method belongs in the interface that
 * stores its aggregate (the partition test fails otherwise).
 *
 * ## Where the aggregates do not line up
 *
 * `LayoutDocumentStore` does not exist, because a layout has no storage method of its own — it is a
 * row of the shared `documents` table, written through `DocumentRowStore`. Routes add exactly one
 * indexed lookup (`RouteDocumentStore.findPublishedRouteByPath`) for the storefront hot path.
 * Content, layout, page, asset and the forms domain's own types all share that one row, which is
 * why the fat part of the old interface could not be split "by aggregate": see the SRV-CX-02 report.
 */
export interface DocumentStorage
  extends
    ContentTypeRegistry,
    TenantSettingsStore,
    DocumentRowStore,
    ContentDocumentStore,
    ContentEntryListStore,
    ContentPublicationStore,
    ContentCollectionStore,
    AssetDocumentStore,
    ContentSnapshotStore,
    DocumentVersionHistory,
    DocumentOpLog,
    LayoutListStore,
    RouteDocumentStore {}
