import type { NotificationsStorage } from "../adapters/postgres";
import { CommsEvents } from "../events";

/**
 * Delivery status transitions (SRV-CM-05 step 2, second half).
 *
 * These moves and their announcements were the last delivery policy inside the BullMQ adapter. They live here because the *rule* — which expected states a move
 * is allowed from, what the row is patched with, and which event that implies — is delivery's, not the worker's: the worker consumes and delegates.
 *
 * Every move goes through the guarded `transitionDeliveryStatus` port, and the event is published **only when the move applied** — the guard and the
 * announcement are one decision, so they are one function. The event-publishers ratchet counts publisher sites per file, so this file is classified there
 * rather than the worker; the total stays 22.
 */

type Storage = Pick<NotificationsStorage, "transitionDeliveryStatus">;
type EventBus = { publish: (topic: string, payload: unknown) => Promise<void> };

/** Record a delivered send. The row records the provider that actually delivered, not the one we hoped for. */
export async function recordSent(
  deps: { storage: Storage; eventBus: EventBus },
  orgId: string,
  deliveryId: string,
  sent: { provider: string; messageId: string },
): Promise<boolean> {
  const transitioned = await deps.storage.transitionDeliveryStatus({
    orgId,
    id: deliveryId,
    expected: ["queued", "sending"],
    next: "sent",
    patch: {
      provider: sent.provider,
      providerMessageId: sent.messageId,
      sentAt: new Date(),
      error: null,
    },
  });
  if (transitioned) {
    await deps.eventBus.publish(CommsEvents.SENT, {
      orgId,
      deliveryId,
      provider: sent.provider,
      messageId: sent.messageId,
    });
  }
  return transitioned;
}

/** Record a terminal failure. `expected` includes `sent` because a push can fail after the row was marked sent by a prior attempt. */
export async function recordFailed(
  deps: { storage: Storage; eventBus: EventBus },
  orgId: string,
  deliveryId: string,
  error: string,
): Promise<boolean> {
  const transitioned = await deps.storage.transitionDeliveryStatus({
    orgId,
    id: deliveryId,
    expected: ["queued", "sending", "sent"],
    next: "failed",
    patch: { error },
  });
  if (transitioned) {
    await deps.eventBus.publish(CommsEvents.FAILED, { orgId, deliveryId, error });
  }
  return transitioned;
}

/** A dead push token is a failure with a fixed reason, kept separate so the reason cannot drift from the word the operator sees. */
export const DEVICE_UNREGISTERED = "device unregistered";

export async function recordDeviceGone(
  deps: { storage: Storage; eventBus: EventBus },
  orgId: string,
  deliveryId: string,
): Promise<boolean> {
  const transitioned = await deps.storage.transitionDeliveryStatus({
    orgId,
    id: deliveryId,
    expected: ["queued", "sending"],
    next: "failed",
    patch: { error: DEVICE_UNREGISTERED },
  });
  if (transitioned) {
    await deps.eventBus.publish(CommsEvents.FAILED, {
      orgId,
      deliveryId,
      error: DEVICE_UNREGISTERED,
    });
  }
  return transitioned;
}
