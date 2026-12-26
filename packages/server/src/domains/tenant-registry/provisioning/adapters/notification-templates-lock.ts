import { sql } from "drizzle-orm";
import type { Database } from "../../../../drizzle";

/**
 * Cross-replica serialization for notification-template provisioning (D-034 review P2).
 *
 * The ensurer is read-check-write across two content services: two concurrent runs (a retry and the
 * repair route, or two provisioning workers) could both see no welcome row and both create one. The
 * advisory lock is transaction-scoped, so a failed run releases it; the holder runs the content
 * operations while the lock transaction is open. Same pattern as auth's admin-lifecycle lock, with
 * a separate namespace so a notification-template repair never blocks an account lifecycle action.
 */
export const NOTIFICATION_TEMPLATES_LOCK_NAMESPACE =
  "noname:tenant-registry:notification-templates";

export function createNotificationTemplatesLock(db: Database) {
  return async <T>(orgId: string, work: () => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${NOTIFICATION_TEMPLATES_LOCK_NAMESPACE}), hashtext(${orgId}))`,
      );
      return work();
    });
}
