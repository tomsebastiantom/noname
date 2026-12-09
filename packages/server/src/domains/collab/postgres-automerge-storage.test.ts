import * as Automerge from "@automerge/automerge";
import type { AnyDocumentId, Chunk, StorageKey } from "@automerge/automerge-repo/slim";
import { Repo } from "@automerge/automerge-repo/slim";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  automergeStorageKeyMatchesPrefix,
  encodeAutomergeStorageKey,
} from "./automerge-storage-key";
import type { CollabAutomergeChunkStore } from "./collab-automerge-chunk-store";
import { PostgresAutomergeStorageAdapter } from "./postgres-automerge-storage";

/**
 * Deliberately swallowed failures land here so the assertions can name the site (the real
 * `noteSwallowed` also increments a metric and logs).
 */
const swallowed: { site: string; cause: unknown }[] = [];
vi.mock("../../platform/swallowed", () => ({
  noteSwallowed: (site: string, cause: unknown) => {
    swallowed.push({ site, cause });
  },
}));

function createMemoryCollabAutomergeChunkStore(): CollabAutomergeChunkStore {
  const rows = new Map<string, Uint8Array>();

  function rowKey(orgId: string, layoutDocumentId: string, storageKey: string): string {
    return `${orgId}\0${layoutDocumentId}\0${storageKey}`;
  }

  return {
    async load(orgId, layoutDocumentId, key) {
      return rows.get(rowKey(orgId, layoutDocumentId, encodeAutomergeStorageKey(key)));
    },
    async save(orgId, layoutDocumentId, key, data) {
      rows.set(rowKey(orgId, layoutDocumentId, encodeAutomergeStorageKey(key)), data);
    },
    async remove(orgId, layoutDocumentId, key) {
      rows.delete(rowKey(orgId, layoutDocumentId, encodeAutomergeStorageKey(key)));
    },
    async loadRange(orgId, layoutDocumentId, keyPrefix) {
      const prefix = encodeAutomergeStorageKey(keyPrefix);
      const chunks: Chunk[] = [];
      for (const [compound, data] of rows.entries()) {
        const [storedOrg, storedLayout, storageKey] = compound.split("\0");
        if (storedOrg !== orgId || storedLayout !== layoutDocumentId) continue;
        if (!automergeStorageKeyMatchesPrefix(storageKey, keyPrefix)) continue;
        if (prefix && storageKey !== prefix && !storageKey.startsWith(`${prefix}\x1f`)) continue;
        chunks.push({
          key: storageKey.split("\x1f").map((segment) => decodeURIComponent(segment)),
          data,
        });
      }
      return chunks;
    },
    async removeRange(orgId, layoutDocumentId, keyPrefix) {
      const matches = await this.loadRange(orgId, layoutDocumentId, keyPrefix);
      for (const chunk of matches) {
        await this.remove(orgId, layoutDocumentId, chunk.key as StorageKey);
      }
    },
  };
}

describe("PostgresAutomergeStorageAdapter", () => {
  it("save/load/remove chunks for one layout scope", async () => {
    const store = createMemoryCollabAutomergeChunkStore();
    const adapter = new PostgresAutomergeStorageAdapter(store, "org-1", "layout-1");
    const key = ["doc-1", "snapshot", "hash-a"];
    const data = new Uint8Array([1, 2, 3]);

    await adapter.save(key, data);
    await expect(adapter.load(key)).resolves.toEqual(data);

    const range = await adapter.loadRange(["doc-1"]);
    expect(range).toHaveLength(1);
    expect(range[0]?.data).toEqual(data);

    await adapter.remove(key);
    await expect(adapter.load(key)).resolves.toBeUndefined();
  });

  it("does not leak chunks across layouts in the same org", async () => {
    const store = createMemoryCollabAutomergeChunkStore();
    const layoutA = new PostgresAutomergeStorageAdapter(store, "org-1", "layout-a");
    const layoutB = new PostgresAutomergeStorageAdapter(store, "org-1", "layout-b");
    const key = ["doc-1", "incremental", "x"];

    await layoutA.save(key, new Uint8Array([9]));
    await expect(layoutB.load(key)).resolves.toBeUndefined();
  });
});

/** The store writes fail the way Postgres failed in the live walk: `55P03`, wrapped by Drizzle. */
function lockTimeout(): Error {
  return new Error(`Failed query: insert into "collab_automerge_chunks" …`, {
    cause: Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }),
  });
}

function createFailingChunkStore(): CollabAutomergeChunkStore {
  const empty = async () => undefined;
  return {
    load: empty,
    save: async () => {
      throw lockTimeout();
    },
    remove: async () => {
      throw lockTimeout();
    },
    loadRange: async () => [],
    removeRange: async () => {
      throw lockTimeout();
    },
  } as unknown as CollabAutomergeChunkStore;
}

describe("the automerge storage boundary never rejects a cache write (L46)", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (cause: unknown) => {
    unhandled.push(cause);
  };

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    unhandled.length = 0;
    swallowed.length = 0;
  });

  it("resolves save/remove/removeRange when the chunk store rejects, and reports it", async () => {
    const adapter = new PostgresAutomergeStorageAdapter(
      createFailingChunkStore(),
      "org-1",
      "layout-1",
    );

    await expect(
      adapter.save(["doc-1", "snapshot", "h"], new Uint8Array([1])),
    ).resolves.toBeUndefined();
    await expect(adapter.remove(["doc-1", "snapshot", "h"])).resolves.toBeUndefined();
    await expect(adapter.removeRange(["doc-1"])).resolves.toBeUndefined();

    expect(swallowed.map((entry) => entry.site)).toEqual([
      "collab.automerge-chunk-save",
      "collab.automerge-chunk-remove",
      "collab.automerge-chunk-remove-range",
    ]);
  });

  it("keeps a save rejection from becoming an unhandled rejection through automerge-repo", async () => {
    process.on("unhandledRejection", onUnhandled);

    const adapter = new PostgresAutomergeStorageAdapter(
      createFailingChunkStore(),
      "org-1",
      "layout-1",
    );
    const repo = new Repo({
      network: [],
      storage: adapter,
      saveDebounceRate: 5,
    });
    const handle = repo.import<{ text: string }>(
      Automerge.save(Automerge.from({ text: "initial" })),
      { docId: "test-doc" as unknown as AnyDocumentId },
    );
    handle.change((doc) => {
      doc.text = "edited";
    });

    // Both writes automerge-repo starts on a change: the debounced `saveDoc` throttle (`void`ed by the
    // repo — a rejection there was the process exit in the walk) and `flush()`, which shutdown awaits.
    await repo.flush();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(repo.shutdown()).resolves.toBeUndefined();

    expect(unhandled).toEqual([]);
    expect(swallowed.length).toBeGreaterThan(0);
  });
});
