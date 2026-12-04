import type { CommsDeliveryRow, NotificationsStorage } from "../adapters/postgres";

/**
 * Attempt accounting for one delivery (SRV-CM-05 step 2).
 *
 * BullMQ's `attemptsMade` counts the attempts that already finished, not the one that is starting, so
 * the row's `attemptCount` is that number plus one. It is recorded *before* the transport is called,
 * so a process that dies mid-send still shows that an attempt was made; the same number decides when
 * a failure is the delivery's final state instead of another retry.
 */
export interface DeliveryAttempt {
  /** The attempt about to run, 1-based. */
  count: number;
  /** True when this is the job's last attempt, so a failure is terminal. */
  isFinal: boolean;
}

export function attemptFromJob(job: {
  attemptsMade: number;
  opts: { attempts?: number };
}): DeliveryAttempt {
  const count = job.attemptsMade + 1;
  return { count, isFinal: count >= (job.opts.attempts ?? 1) };
}

/** Records the attempt on the row before the transport runs. */
export function beginAttempt(
  storage: Pick<NotificationsStorage, "updateDelivery">,
  deliveryId: string,
  attempt: DeliveryAttempt,
): Promise<void> {
  return storage.updateDelivery(deliveryId, { attemptCount: attempt.count });
}

/**
 * A retried delivery is still `failed` until a worker starts it: `retryDelivery` enqueues without
 * writing the row (a crash between the two used to strand it), so the reset happens here, at the
 * start of the attempt that the retry job asked for.
 */
export function needsRetryReset(row: Pick<CommsDeliveryRow, "status">): boolean {
  return row.status === "failed";
}

/** A retry is a transition, not an assignment: the row must still be `failed` for the reset to apply. */
export async function resetForRetry(
  deps: { storage: Pick<NotificationsStorage, "transitionDeliveryStatus"> },
  orgId: string,
  deliveryId: string,
): Promise<boolean> {
  return deps.storage.transitionDeliveryStatus({
    orgId,
    id: deliveryId,
    expected: "failed",
    next: "queued",
    patch: { error: null, attemptCount: 0 },
  });
}
