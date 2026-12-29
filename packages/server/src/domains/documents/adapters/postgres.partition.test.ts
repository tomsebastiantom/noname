import { describe, expect, it } from "vitest";
import type { Database } from "../../../drizzle";
import type {
  AssetDocumentStore,
  ContentCollectionStore,
  ContentDocumentStore,
  ContentEntryListStore,
  ContentPublicationStore,
  ContentSnapshotStore,
  ContentTypeRegistry,
  DocumentOpLog,
  DocumentRowStore,
  DocumentStorage,
  DocumentVersionHistory,
  LayoutListStore,
  RouteDocumentStore,
  TenantSettingsStore,
} from "../../../kernel/documents/ports";
import { REFS_READER_MEMBERS } from "../../../kernel/documents/ports";
import type { FormListStore } from "../../forms/ports";
import type { PlatformAdminStore } from "../../platform-admin/ports";
import type { WorkflowTokenDocumentStore } from "../../workflows";
import { createPostgresDocumentStorage } from "./postgres";

/**
 * SRV-CX-02, increment 1 — the guard that stops `DocumentStorage` from growing back.
 *
 * `DocumentStorage` is now the composition of the aggregate-scoped stores. That only stays true if
 * something pins the partition, so this test asserts three things:
 *
 * 1. every key of the composite is claimed by exactly one store (no method in two stores),
 * 2. the stores together cover the composite — and nothing else, which is what "the composite
 *    must not declare a member of its own" means at runtime: the real adapter's surface must be
 *    *exactly* the ledger below,
 * 3. the ownership ledger is honest: each name below is checked to be a key of the interface it is
 *    filed under, and each interface is checked to be disjoint from the other eight.
 *
 * (1) and (2) run in `vitest` and are gate-enforced. (3) is a type-level check — test files are
 * excluded from the package `typecheck` script, so it is enforced by
 * `pnpm --filter @noname/server typecheck:test`.
 *
 * A new storage method belongs in the store that owns its aggregate, and in this ledger. Adding it
 * to `DocumentStorage` directly fails (2); filing it twice fails (1).
 */

/** The stores, by the name each interface is declared under. */
interface Stores {
  ContentTypeRegistry: ContentTypeRegistry;
  TenantSettingsStore: TenantSettingsStore;
  DocumentRowStore: DocumentRowStore;
  ContentDocumentStore: ContentDocumentStore;
  ContentEntryListStore: ContentEntryListStore;
  ContentPublicationStore: ContentPublicationStore;
  ContentCollectionStore: ContentCollectionStore;
  AssetDocumentStore: AssetDocumentStore;
  ContentSnapshotStore: ContentSnapshotStore;
  DocumentVersionHistory: DocumentVersionHistory;
  DocumentOpLog: DocumentOpLog;
  LayoutListStore: LayoutListStore;
  RouteDocumentStore: RouteDocumentStore;
}

type StoreName = keyof Stores;

/**
 * Who owns which method.
 *
 * Deliberately written out rather than derived: a derived list would agree with whatever the
 * interfaces happen to say, and the point is to disagree with a careless change.
 */
const PARTITION = {
  ContentTypeRegistry: [
    "createContentType",
    "findContentTypes",
    "findContentTypeByName",
    "updateContentType",
  ],
  TenantSettingsStore: [
    "getTenantSettings",
    "findOrgIdByStoreSlug",
    "findOrgIdByOAuthConnectionId",
    "upsertTenantSettings",
  ],
  DocumentRowStore: [
    "createDocument",
    "listDocuments",
    "countDocuments",
    "findDocument",
    "findDocumentById",
    "findDocumentsByIds",
    "findDocumentsPage",
    "updateDocument",
    "publishDocument",
    "archiveDocument",
    "unarchiveDocument",
    "changeDocumentOwner",
    "getDocumentLifecycle",
    "deleteDocument",
    "findDocumentsWithDataMentioning",
  ],
  ContentDocumentStore: ["listPublishedContent", "findDocumentsBySearchText"],
  ContentEntryListStore: ["listContentEntryRows"],
  ContentPublicationStore: [
    "listContentPublications",
    "countPublishedContentByLocale",
    "publishContentLocales",
  ],
  ContentCollectionStore: ["findCollectionSlug", "findCollectionIdBySlug"],
  AssetDocumentStore: ["findAssetByHash", "listAssetPage"],
  ContentSnapshotStore: [
    "createSnapshot",
    "getSnapshot",
    "listSnapshots",
    "publishToPreview",
    "promoteSnapshot",
    "findSnapshotDocument",
    "findSnapshotDocuments",
    "listSnapshotDocuments",
  ],
  DocumentVersionHistory: ["listVersions", "versionAt"],
  DocumentOpLog: ["recordDocumentOp", "listDocumentOps"],
  LayoutListStore: ["listLayoutRows"],
  RouteDocumentStore: ["findPublishedRouteByPath", "listRouteRows"],
} as const satisfies { [N in StoreName]: readonly (keyof Stores[N])[] };

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type KeysOf<N extends StoreName> = keyof Stores[N];

/**
 * The shared Postgres adapter also serves the narrow list stores owned by the forms and workflow-token
 * domains. Those methods are deliberately **not** members of `DocumentStorage` (storage.ts: a new storage
 * method belongs to the interface of the aggregate that owns it; the forms/workflow domains pass their own
 * port to their service). The adapter exposes the intersection, and this closed ledger names each
 * extension's owning domain port so the surface cannot grow silently.
 */
interface AdapterExtensions {
  FormListStore: Pick<FormListStore, "listFormRows">;
  PlatformAdminStore: Pick<
    PlatformAdminStore,
    | "listPlatformAdminRows"
    | "listOpenPlatformAdminRoutes"
    | "listPublishedPlatformAdminRows"
    | "getLatestPlatformAdminSnapshot"
    | "listLatestPlatformAdminSnapshots"
    | "listPlatformAdminVersions"
    | "withPlatformAdminTransaction"
  >;
  WorkflowTokenDocumentStore: Pick<WorkflowTokenDocumentStore, "listWorkflowTokenRows">;
}

const EXTENSION_LEDGER = {
  FormListStore: ["listFormRows"],
  PlatformAdminStore: [
    "listPlatformAdminRows",
    "listOpenPlatformAdminRoutes",
    "listPublishedPlatformAdminRows",
    "getLatestPlatformAdminSnapshot",
    "listLatestPlatformAdminSnapshots",
    "listPlatformAdminVersions",
    "withPlatformAdminTransaction",
  ],
  WorkflowTokenDocumentStore: ["listWorkflowTokenRows"],
} as const satisfies {
  [N in keyof AdapterExtensions]: readonly (keyof AdapterExtensions[N])[];
};

type ExtensionKeys = {
  [N in keyof AdapterExtensions]: keyof AdapterExtensions[N];
}[keyof AdapterExtensions];
const _extensionsAreOwnedByDomainPorts: Equal<
  ExtensionKeys,
  (typeof EXTENSION_LEDGER)[keyof typeof EXTENSION_LEDGER][number]
> = true;
const _extensionsAreOutsideTheComposite: Equal<ExtensionKeys & keyof DocumentStorage, never> = true;
void [_extensionsAreOwnedByDomainPorts, _extensionsAreOutsideTheComposite];

// (3a) The composite is exactly the union of the stores: no member of its own.
type AllStoreKeys = { [N in StoreName]: KeysOf<N> }[StoreName];
const _compositeIsExactlyTheStores: Equal<keyof DocumentStorage, AllStoreKeys> = true;

// (3b) No two stores share a key.
type KeysOfOtherStores<N extends StoreName> = {
  [K in Exclude<StoreName, N>]: KeysOf<K>;
}[Exclude<StoreName, N>];
type DisjointPairs = {
  [N in StoreName]: Equal<KeysOf<N>, Exclude<KeysOf<N>, KeysOfOtherStores<N>>>;
};
const disjointPairs: DisjointPairs = {
  ContentTypeRegistry: true,
  TenantSettingsStore: true,
  DocumentRowStore: true,
  ContentDocumentStore: true,
  ContentEntryListStore: true,
  ContentPublicationStore: true,
  ContentCollectionStore: true,
  AssetDocumentStore: true,
  ContentSnapshotStore: true,
  DocumentVersionHistory: true,
  DocumentOpLog: true,
  LayoutListStore: true,
  RouteDocumentStore: true,
};

/** The surface the real adapter publishes: the ground truth for "what `DocumentStorage` is". */
const storage = createPostgresDocumentStorage({} as unknown as Database);
const adapterKeys = Object.keys(storage).sort();
const declaredKeys = [
  ...Object.values(PARTITION).flat(),
  ...Object.values(EXTENSION_LEDGER).flat(),
];

describe("DocumentStorage partition", () => {
  it("claims every method in exactly one store", () => {
    const duplicates = declaredKeys.filter((key, index) => declaredKeys.indexOf(key) !== index);
    expect(duplicates).toEqual([]);
  });

  it("covers the composite plus the explicit domain-owned list stores, and nothing else", () => {
    // Sorted set equality, so a method added to the adapter without a store to own it fails here,
    // as does a store key the adapter cannot serve. Domain-owned extension methods must appear in
    // EXTENSION_LEDGER above; they are not smuggled into DocumentStorage by this guard.
    expect([...new Set(declaredKeys)].sort()).toEqual(adapterKeys);
  });

  it("gives each store a non-empty, visible slice", () => {
    expect(
      Object.fromEntries(Object.entries(PARTITION).map(([store, keys]) => [store, keys.length])),
    ).toEqual({
      ContentTypeRegistry: 4,
      TenantSettingsStore: 4,
      DocumentRowStore: 15,
      ContentDocumentStore: 2,
      ContentEntryListStore: 1,
      ContentPublicationStore: 3,
      ContentCollectionStore: 2,
      AssetDocumentStore: 2,
      ContentSnapshotStore: 8,
      DocumentVersionHistory: 2,
      DocumentOpLog: 2,
      LayoutListStore: 1,
      RouteDocumentStore: 2,
    });
  });

  it("keeps the stores pairwise disjoint", () => {
    expect(Object.values(disjointPairs)).toEqual(Object.values(disjointPairs).map(() => true));
  });

  it("keeps the adapter's domain-owned list stores explicit", () => {
    expect(
      Object.fromEntries(
        Object.entries(EXTENSION_LEDGER).map(([store, keys]) => [store, keys.length]),
      ),
    ).toEqual({ FormListStore: 1, PlatformAdminStore: 7, WorkflowTokenDocumentStore: 1 });
  });
});

describe("the refs read view (SRV-CX-02 increment 6)", () => {
  it("is a view over three stores, not a fourth owner", async () => {
    // Reference resolution reads across aggregates, so it gets a Pick rather than a store: the three methods must stay owned by
    // the row store, the snapshot store and the content-type registry, and this asserts the view names exactly those three.
    const { RefsReader }: { RefsReader: unknown } = {} as { RefsReader: unknown };
    void RefsReader; // type-only: the compile-time half is in ports/partition.ts

    expect([...REFS_READER_MEMBERS].sort()).toEqual([
      "findContentTypeByName",
      "findDocumentsByIds",
      "findSnapshotDocuments",
    ]);
  });
});
