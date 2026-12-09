import { describe, expect, it } from "vitest";
import { createCommerceProviderEventMappings } from "./capabilities";

/**
 * VER-08 remainder (1): the provider's own event time is carried on the event by webhook ingress, as an **ISO string** —
 * the event is serialized into a BullMQ job, so a `Date` would arrive with its type quietly wrong. A mapping therefore reads
 * one field instead of probing the provider's data object, which for several event types carries no time at all.
 */
const mappings = createCommerceProviderEventMappings();

function paidEvent(occurredAt?: string) {
  return {
    orgId: "org-1",
    integrationId: "stripe",
    connectionId: "conn-1",
    providerEventId: "evt-1",
    eventType: "checkout.session.completed",
    ...(occurredAt ? { occurredAt } : {}),
    payload: {
      payment_status: "paid",
      client_reference_id: "cart-1",
      payment_intent: "pi-1",
      amount_total: 2500,
      currency: "cad",
      metadata: { aggregateInstanceId: "cart-1" },
    },
  };
}

describe("payment time comes from the event, not the payload", () => {
  it("uses the ingress-stamped time", () => {
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const normalized = mapping?.normalize(paidEvent("2026-09-02T10:00:00.000Z"));

    expect(normalized?.params.paidAt).toBe("2026-09-02T10:00:00.000Z");
  });

  it("survives the queue boundary", () => {
    // The event is JSON-serialized into the job; a Date carrier would arrive as a string with the wrong type and be
    // discarded by an `instanceof` check.
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const serialized = JSON.parse(
      JSON.stringify(paidEvent("2026-09-02T10:00:00.000Z")),
    ) as ReturnType<typeof paidEvent>;

    expect(mapping?.normalize(serialized)?.params.paidAt).toBe("2026-09-02T10:00:00.000Z");
  });

  it("ignores a payload `created`", () => {
    // The payload here is the provider's data object; its `created` is a different instant (the charge's), which is why the
    // vertical reads only what the ingress stamped.
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const event = paidEvent();
    const normalized = mapping?.normalize({
      ...event,
      payload: { ...event.payload, created: 1_786_000_000 },
    });

    expect(normalized?.params.paidAt).toBeUndefined();
  });

  it("stamps a refund from the refund event, not the clock", () => {
    const mapping = mappings.find((entry) => entry.eventType === "charge.refunded");
    const normalized = mapping?.normalize({
      orgId: "org-1",
      integrationId: "stripe",
      connectionId: "conn-1",
      providerEventId: "evt-2",
      eventType: "charge.refunded",
      occurredAt: "2026-09-03T11:00:00.000Z",
      payload: {
        id: "ch_1",
        status: "succeeded",
        amount_refunded: 2500,
        metadata: { aggregateInstanceId: "cart-1" },
      },
    });

    expect(normalized?.params.refundedAt).toBe("2026-09-03T11:00:00.000Z");
  });

  it("is deterministic and absent when the event carries no time", () => {
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const first = mapping?.normalize(paidEvent());
    const second = mapping?.normalize(paidEvent());

    expect(first?.params.paidAt).toBeUndefined();
    expect(first?.params.paidAt).toBe(second?.params.paidAt);
  });
});
