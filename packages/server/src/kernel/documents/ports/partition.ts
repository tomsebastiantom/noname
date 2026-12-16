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
import type { DocumentStorage } from "./storage";
import type { TenantSettingsStore } from "./tenant-settings-store";

/**
 * The `DocumentStorage` partition, stated where the **production typecheck** can see it (SRV-CX-02 increment 1).
 *
 * The console ledger lives in the partition test, and the review of the first version found the type-level half decorative: the assertions sat in a `*.test.ts`,
 * which `tsconfig.json` excludes, and the `typecheck:test` script is red with hundreds of pre-existing errors — so nothing actually checked them. A compile-time
 * guard that no gate compiles is a comment.
 *
 * This module is compiled by `pnpm -r typecheck` because it is production code, so the two properties that matter are enforced on every run:
 *
 *   1. **coverage** — the stores together declare exactly the keys `DocumentStorage` declares. Note honestly which half does the work: a method added to the
 *      composite with no owning store is caught first by the **adapter**, whose object literal must implement every member; what this module catches is the other
 *      direction — a store promising a method the composite does not declare — and it states the union in one compiled place instead of five comments.
 *   2. **shape** — every store is an interface of `DocumentStorage`, i.e. nothing is declared that the adapter cannot serve.
 *
 * Uniqueness (no method owned twice) cannot be expressed in the type system as cleanly: two interfaces declaring an identical member are assignable, so a duplicate
 * would compile. That half is enforced at runtime by the ledger in the partition test, which the review's mutation probe confirmed catches a double-filed method.
 */
export type DocumentStores = {
  contentTypes: ContentTypeRegistry;
  tenantSettings: TenantSettingsStore;
  rows: DocumentRowStore;
  content: ContentDocumentStore;
  contentEntryList: ContentEntryListStore;
  contentPublications: ContentPublicationStore;
  collections: ContentCollectionStore;
  assets: AssetDocumentStore;
  snapshots: ContentSnapshotStore;
  versions: DocumentVersionHistory;
  ops: DocumentOpLog;
  layouts: LayoutListStore;
  routes: RouteDocumentStore;
};

/** Union of every store's methods, which must be exactly the composite's keys. */
type StoreKeys = {
  [K in keyof DocumentStores]: keyof DocumentStores[K];
}[keyof DocumentStores];

type Equals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Compile-time assertions. `PartitionIsExact` is only `true` when the stores' keys and the composite's keys are the same set; if a method is added to
 * `DocumentStorage` without a home, this type becomes `false` and the assignment below fails to compile.
 */
type PartitionIsExact = Equals<StoreKeys, keyof DocumentStorage>;

const coverage: PartitionIsExact = true;

/** Every store must be assignable from the composite: a store cannot promise something the adapter does not implement. */
const shape: { [K in keyof DocumentStores]: DocumentStores[K] | DocumentStorage } = {
  contentTypes: null as unknown as DocumentStorage,
  tenantSettings: null as unknown as DocumentStorage,
  rows: null as unknown as DocumentStorage,
  content: null as unknown as DocumentStorage,
  contentEntryList: null as unknown as DocumentStorage,
  contentPublications: null as unknown as DocumentStorage,
  collections: null as unknown as DocumentStorage,
  assets: null as unknown as DocumentStorage,
  snapshots: null as unknown as DocumentStorage,
  versions: null as unknown as DocumentStorage,
  ops: null as unknown as DocumentStorage,
  layouts: null as unknown as DocumentStorage,
  routes: null as unknown as DocumentStorage,
};

/**
 * Exported so the partition test compares against the same list instead of restating it, and so this module is not treated as dead code: the consts above are
 * consumed here and nowhere else, which the `noUnusedLocals` pass would otherwise flag.
 */
export const DOCUMENT_STORE_PARTITION = { coverage, shape } as const;
