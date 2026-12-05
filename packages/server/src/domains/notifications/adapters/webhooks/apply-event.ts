import { eventBus } from "../../../../kernel/runtime/event-bus";
import { type DeliveryStatus, nextDeliveryStatus } from "../../delivery-state";
import { CommsEvents } from "../../events";
import { suppressionChannelFor, suppressionReasonForEvent } from "../../suppression";
import type { NotificationsStorage } from "../postgres";
import type { NormalizedCommsWebhookEvent } from "./types";

export async function applyCommsWebhookEvent(
  storage: NotificationsStorage,
  normalized: NormalizedCommsWebhookEvent,
): Promise<{ received: true; matched: boolean; duplicate?: boolean }> {
  const delivery = await storage.findDeliveryByProviderMessageId(
    normalized.provider,
    normalized.providerMessageId,
  );
  if (!delivery) {
    return { received: true, matched: false };
  }

  const { duplicate } = await storage.insertDeliveryEvent({
    id: crypto.randomUUID(),
    orgId: delivery.orgId,
    deliveryId: delivery.id,
    eventType: normalized.eventType,
    occurredAt: normalized.occurredAt,
    providerEventId: normalized.providerEventId,
    rawPayload: normalized.rawPayload,
  });

  // Providers deliver callbacks unordered: an `undelivered` for a message that already arrived must not overwrite it.
  // The transition function decides legality; the guarded write makes "the row moved under us" a no-op rather than a
  // blind patch (SRV-CM-02).
  const event =
    normalized.eventType === "bounced"
      ? ("bounced" as const)
      : normalized.eventType === "delivered"
        ? ("delivered" as const)
        : normalized.eventType === "failed"
          ? ("failed" as const)
          : null;
  if (event && delivery.status) {
    const next = nextDeliveryStatus(delivery.status as DeliveryStatus, event);
    if (next) {
      await storage.transitionDeliveryStatus({
        orgId: delivery.orgId,
        id: delivery.id,
        expected: delivery.status,
        next,
      });
    }
  }

  // RFC-COMMS-001 §4.3: a hard bounce or a complaint is terminal for the address. Recording it and
  // then sending again is what the old code did; this is the write that stops that.
  // Sandbox deliveries were never really sent, so they must not poison the allowlist address.
  const reason = suppressionReasonForEvent(normalized.eventType);
  const channel = suppressionChannelFor(delivery.channel);
  if (reason && channel && !delivery.sandbox) {
    await storage.addSuppression({
      orgId: delivery.orgId,
      channel,
      address: delivery.toAddress,
      reason,
      provider: normalized.provider,
      providerEventId: normalized.providerEventId,
    });
  }

  // A provider retry re-delivers the same event; the row already moved and the callback already announced. The
  // `duplicate` flag is the sink's answer for exactly that, so only the first application announces.
  if (!duplicate) {
    // The callback is a delivery fact every consumer may need (a workflow `await` on a delivery is the first). The bus
    // is the seam: notifications says what happened, workflows subscribes, and neither imports the other's domain.
    await eventBus.publish(CommsEvents.DELIVERY_OUTCOME, {
      orgId: delivery.orgId,
      deliveryId: delivery.id,
      event: normalized.eventType,
      provider: normalized.provider,
      occurredAt: normalized.occurredAt.toISOString(),
    });
  }

  return { received: true, matched: true, duplicate };
}
