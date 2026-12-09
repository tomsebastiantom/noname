import type { Chunk, StorageAdapterInterface, StorageKey } from "@automerge/automerge-repo/slim";
import { noteSwallowed } from "../../platform/swallowed";
import type { CollabAutomergeChunkStore } from "./collab-automerge-chunk-store";

/**
 * Record a failed cache write instead of letting it escape (L46).
 *
 * automerge-repo 2.5.6 fires every storage write as a fire-and-forget promise: `Repo` keeps
 * `saveDoc` and `saveSyncState` in an `asyncThrottle` and calls them with `void` (`dist/Repo.js`,
 * `#saveFn` and `#saveSyncState`), and `Repo.shutdown()` returns `flush()`, which awaits
 * `saveDoc` directly. Our adapter forwarded the chunk store's rejection unchanged, so a single
 * Postgres `55P03` (lock timeout) became either an unhandled rejection — Node 20+ ends the process,
 * which is the crash this lane fixes — or a rejecting `shutdown()` that `leavePeer` also discards
 * with `void`.
 *
 * Swallowing is safe *here* and only here: the chunk store is a rehydration cache for the Automerge
 * history, while the layout row is the authoritative spec (the room writes it from the same document,
 * and `createRoom` converges a rehydrated document onto that row). A lost chunk write costs one
 * cold-start rehydration, not an edit — the retry inside the store means it usually does not even
 * cost that.
 */
function reportAndSwallow(site: string) {
  return (cause: unknown): void => {
    noteSwallowed(site, cause);
  };
}

/** Scoped automerge-repo storage for one layout document (multi-server + cold-start). */
export class PostgresAutomergeStorageAdapter implements StorageAdapterInterface {
  constructor(
    private readonly store: CollabAutomergeChunkStore,
    private readonly orgId: string,
    private readonly layoutDocumentId: string,
  ) {}

  load(key: StorageKey): Promise<Uint8Array | undefined> {
    return this.store.load(this.orgId, this.layoutDocumentId, key);
  }

  save(key: StorageKey, data: Uint8Array): Promise<void> {
    return this.store
      .save(this.orgId, this.layoutDocumentId, key, data)
      .catch(reportAndSwallow("collab.automerge-chunk-save"));
  }

  remove(key: StorageKey): Promise<void> {
    return this.store
      .remove(this.orgId, this.layoutDocumentId, key)
      .catch(reportAndSwallow("collab.automerge-chunk-remove"));
  }

  loadRange(keyPrefix: StorageKey): Promise<Chunk[]> {
    return this.store.loadRange(this.orgId, this.layoutDocumentId, keyPrefix);
  }

  removeRange(keyPrefix: StorageKey): Promise<void> {
    return this.store
      .removeRange(this.orgId, this.layoutDocumentId, keyPrefix)
      .catch(reportAndSwallow("collab.automerge-chunk-remove-range"));
  }
}
