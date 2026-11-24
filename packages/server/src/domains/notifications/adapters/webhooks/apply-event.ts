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

  if (normalized.eventType === "bounced" || normalized.eventType === "failed") {
    await storage.updateDelivery(delivery.id, { status: "failed" });
  } else if (normalized.eventType === "delivered" && delivery.status === "sent") {
    await storage.updateDelivery(delivery.id, { status: "delivered" });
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

  return { received: true, matched: true, duplicate };
}
