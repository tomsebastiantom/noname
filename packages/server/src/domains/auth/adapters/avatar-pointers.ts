import { and, eq } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type { AvatarPointerStore } from "../ports";
import { authAvatarPointers } from "../schema";

/**
 * The local avatar pointer projection, over the `auth_avatar_pointers` table (H1).
 *
 * The row is the authority for a read. ZITADEL metadata is written through best effort beside this row for portability;
 * it is never consulted on the delivery path. That split is the whole point of the change: an IdP outage can no longer
 * take down `/session` or an image read, and the two metadata searches per request are gone.
 */
/**
 * The database surface the pointer store needs. Narrow on purpose: the same adapter is built over the pool (normal
 * reads/writes) **and** over a transaction (`tx`) inside the org lock, so the pointer write uses the connection the lock
 * already holds instead of borrowing a second pooled connection (H1 round 3).
 */
export type AvatarPointerDatabase = Pick<Database, "select" | "insert" | "delete">;

export function createAvatarPointerStore(db: AvatarPointerDatabase): AvatarPointerStore {
  return {
    async get(orgId, userId) {
      const [row] = await db
        .select({
          version: authAvatarPointers.version,
          objectKey: authAvatarPointers.objectKey,
        })
        .from(authAvatarPointers)
        .where(and(eq(authAvatarPointers.orgId, orgId), eq(authAvatarPointers.userId, userId)))
        .limit(1);
      return row ? { key: row.objectKey, version: row.version } : null;
    },

    async upsert(orgId, userId, pointer) {
      // A replace moves the pointer in place: the natural key is the transaction, so two versions cannot both be
      // authoritative after a concurrent write.
      const [row] = await db
        .insert(authAvatarPointers)
        .values({
          orgId,
          userId,
          version: pointer.version,
          objectKey: pointer.key,
        })
        .onConflictDoUpdate({
          target: [authAvatarPointers.orgId, authAvatarPointers.userId],
          set: {
            version: pointer.version,
            objectKey: pointer.key,
            updatedAt: new Date(),
          },
        })
        .returning({ orgId: authAvatarPointers.orgId });
      if (!row) throw new StorageError("Failed to write the avatar pointer");
    },

    async insertIfAbsent(orgId, userId, pointer) {
      // Never an update: a concurrent upload is newer than the metadata mirror this backfill is copying.
      const [row] = await db
        .insert(authAvatarPointers)
        .values({
          orgId,
          userId,
          version: pointer.version,
          objectKey: pointer.key,
        })
        .onConflictDoNothing({
          target: [authAvatarPointers.orgId, authAvatarPointers.userId],
        })
        .returning({ orgId: authAvatarPointers.orgId });
      return Boolean(row);
    },

    async delete(orgId, userId) {
      await db
        .delete(authAvatarPointers)
        .where(and(eq(authAvatarPointers.orgId, orgId), eq(authAvatarPointers.userId, userId)));
    },

    async deleteByUser(userId) {
      await db.delete(authAvatarPointers).where(eq(authAvatarPointers.userId, userId));
    },
  };
}
