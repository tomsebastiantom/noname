import type { Database } from "../../../drizzle";
import * as broadcasts from "../broadcast-store";
import * as digest from "../digest";
import type { NotificationsStore } from "../ports";
import * as scheduled from "../scheduled";

/**
 * Postgres implementation of the notifications repository port. The domain used to receive the raw
 * `db` handle and call the repository functions itself; now the composition root builds this store
 * once (B8 S8 residual), so the domain depends on the port and never on drizzle.
 */
export function createNotificationsStore(db: Database): NotificationsStore {
  return {
    scheduleSend: (input) => scheduled.scheduleSend(db, input),
    cancelScheduled: (orgId, cancellationKey) =>
      scheduled.cancelScheduled(db, orgId, cancellationKey),
    listScheduled: (orgId, limit) => scheduled.listScheduled(db, orgId, limit),
    listDueScheduled: (now, limit) => scheduled.listDueScheduled(db, now, limit),
    markScheduledProcessed: (id) => scheduled.markScheduledProcessed(db, id),
    appendDigestItem: (input) => digest.appendDigestItem(db, input),
    listDueDigestGroups: (now, limit) => digest.listDueDigestGroups(db, now, limit),
    markDigestFlushed: (itemIds) => digest.markDigestFlushed(db, itemIds),
    createBroadcast: (input) => broadcasts.createBroadcast(db, input),
    getBroadcast: (orgId, id) => broadcasts.getBroadcast(db, orgId, id),
    claimBroadcastBatch: (id, batchSize) => broadcasts.claimBroadcastBatch(db, id, batchSize),
    recordBroadcastProgress: (id, delta, options) =>
      broadcasts.recordBroadcastProgress(db, id, delta, options),
  };
}
