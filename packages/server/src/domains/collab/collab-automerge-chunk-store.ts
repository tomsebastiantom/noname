import type { Chunk, StorageKey } from "@automerge/automerge-repo/slim";
import { and, eq, or, sql } from "drizzle-orm";
import type { Database } from "../../drizzle";
import {
  AUTOMERGE_STORAGE_KEY_SEP,
  automergeStorageKeyMatchesPrefix,
  decodeAutomergeStorageKey,
  encodeAutomergeStorageKey,
} from "./automerge-storage-key";
import { createRoomWriteQueue } from "./room-write-queue";
import { collabAutomergeChunks } from "./schema";
import { retryTransientWrite, type WriteRetryOptions } from "./write-retry";

export type CollabAutomergeChunkStore = {
  load(orgId: string, layoutDocumentId: string, key: StorageKey): Promise<Uint8Array | undefined>;
  save(orgId: string, layoutDocumentId: string, key: StorageKey, data: Uint8Array): Promise<void>;
  remove(orgId: string, layoutDocumentId: string, key: StorageKey): Promise<void>;
  loadRange(orgId: string, layoutDocumentId: string, keyPrefix: StorageKey): Promise<Chunk[]>;
  removeRange(orgId: string, layoutDocumentId: string, keyPrefix: StorageKey): Promise<void>;
};

function binaryToBase64(data: Uint8Array): string {
  return Buffer.from(data).toString("base64");
}

function binaryFromBase64(encoded: string): Uint8Array {
  return new Uint8Array(Buffer.from(encoded, "base64"));
}

/**
 * Writes for one room are serialized and retried (L46).
 *
 * automerge-repo saves the same document from two places at once — its debounced `saveDoc` throttle
 * and `Repo.flush()` (called by `shutdown()`), which bypasses that throttle — and a room rebuilt from
 * a reconnect saves the same chunk keys again. Two upserts of the same
 * `(org, layout, storage_key)` queue on the unique index; beyond `lock_timeout` Postgres cancels one
 * with `55P03`. Resubmitting the loser after the winner commits is the correct answer (the upsert is
 * idempotent — `on conflict do update`), so every mutating entry point takes the room's write lane and
 * repeats the statement on `55P03`/`40P01`/`40001` with bounded backoff.
 *
 * Reads are untouched: a read never holds what a concurrent write waits on, and a slow read is not a
 * lost race.
 */
export function createPostgresCollabAutomergeChunkStore(
  db: Database,
  options: { retry?: WriteRetryOptions } = {},
): CollabAutomergeChunkStore {
  const writes = createRoomWriteQueue();
  const retry = options.retry ?? {};

  function writeForRoom<T>(
    orgId: string,
    layoutDocumentId: string,
    write: () => Promise<T>,
  ): Promise<T> {
    return writes.run(`${orgId}:${layoutDocumentId}`, () => retryTransientWrite(write, retry));
  }

  return {
    async load(orgId, layoutDocumentId, key) {
      const storageKey = encodeAutomergeStorageKey(key);
      const [row] = await db
        .select({ binary: collabAutomergeChunks.binary })
        .from(collabAutomergeChunks)
        .where(
          and(
            eq(collabAutomergeChunks.orgId, orgId),
            eq(collabAutomergeChunks.layoutDocumentId, layoutDocumentId),
            eq(collabAutomergeChunks.storageKey, storageKey),
          ),
        )
        .limit(1);
      return row ? binaryFromBase64(row.binary) : undefined;
    },

    async save(orgId, layoutDocumentId, key, data) {
      const storageKey = encodeAutomergeStorageKey(key);
      const binary = binaryToBase64(data);
      await writeForRoom(orgId, layoutDocumentId, () =>
        db
          .insert(collabAutomergeChunks)
          .values({
            orgId,
            layoutDocumentId,
            storageKey,
            binary,
          })
          .onConflictDoUpdate({
            target: [
              collabAutomergeChunks.orgId,
              collabAutomergeChunks.layoutDocumentId,
              collabAutomergeChunks.storageKey,
            ],
            set: {
              binary,
              updated_at: new Date(),
            },
          }),
      );
    },

    async remove(orgId, layoutDocumentId, key) {
      const storageKey = encodeAutomergeStorageKey(key);
      await writeForRoom(orgId, layoutDocumentId, () =>
        db
          .delete(collabAutomergeChunks)
          .where(
            and(
              eq(collabAutomergeChunks.orgId, orgId),
              eq(collabAutomergeChunks.layoutDocumentId, layoutDocumentId),
              eq(collabAutomergeChunks.storageKey, storageKey),
            ),
          ),
      );
    },

    async loadRange(orgId, layoutDocumentId, keyPrefix) {
      const prefix = encodeAutomergeStorageKey(keyPrefix);
      const rows = await db
        .select({
          storageKey: collabAutomergeChunks.storageKey,
          binary: collabAutomergeChunks.binary,
        })
        .from(collabAutomergeChunks)
        .where(
          and(
            eq(collabAutomergeChunks.orgId, orgId),
            eq(collabAutomergeChunks.layoutDocumentId, layoutDocumentId),
            prefix
              ? or(
                  eq(collabAutomergeChunks.storageKey, prefix),
                  sql`${collabAutomergeChunks.storageKey} LIKE ${`${prefix}${AUTOMERGE_STORAGE_KEY_SEP}%`}`,
                )
              : sql`true`,
          ),
        );

      return rows
        .filter((row) => automergeStorageKeyMatchesPrefix(row.storageKey, keyPrefix))
        .map((row) => ({
          key: decodeAutomergeStorageKey(row.storageKey),
          data: binaryFromBase64(row.binary),
        }));
    },

    async removeRange(orgId, layoutDocumentId, keyPrefix) {
      // One lane task for the whole range: a compaction removes several chunks, and interleaving a
      // save between them would resurrect a chunk the compaction just replaced.
      await writeForRoom(orgId, layoutDocumentId, async () => {
        const rows = await db
          .select({ storageKey: collabAutomergeChunks.storageKey })
          .from(collabAutomergeChunks)
          .where(
            and(
              eq(collabAutomergeChunks.orgId, orgId),
              eq(collabAutomergeChunks.layoutDocumentId, layoutDocumentId),
            ),
          );

        const toDelete = rows
          .map((row) => row.storageKey)
          .filter((storageKey) => automergeStorageKeyMatchesPrefix(storageKey, keyPrefix));
        if (toDelete.length === 0) return;

        for (const storageKey of toDelete) {
          await db
            .delete(collabAutomergeChunks)
            .where(
              and(
                eq(collabAutomergeChunks.orgId, orgId),
                eq(collabAutomergeChunks.layoutDocumentId, layoutDocumentId),
                eq(collabAutomergeChunks.storageKey, storageKey),
              ),
            );
        }
      });
    },
  };
}

/**
 * Automerge chunks live in Postgres — the one place `loadRange` is a real range query.
 *
 * `StorageAdapter` is a key/value store *with range queries* (the automerge-repo contract), which is what
 * SQL indexes give you directly. Object storage was tried here and removed: S3 has prefix LIST plus one GET
 * per chunk, no range index, and a stale `R2_ENDPOINT` turned every layout-collab join into a websocket
 * `4500 join failed` long after boot. There is no fallback and no second store: one implementation.
 */
export function createCollabAutomergeChunkStore(db: Database): CollabAutomergeChunkStore {
  return createPostgresCollabAutomergeChunkStore(db);
}
