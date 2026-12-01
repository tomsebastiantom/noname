import { describe, expect, it, vi } from "vitest";
import { createCommerceProviderEventMappings } from "./capabilities";
import { type CommerceEvidencePort, createCommerceOrderProjector } from "./order-projection";

/**
 * VER-08: `paidAt` was stamped with `new Date()` during normalization and the projection *preferred* that stamp over the
 * persisted transition, so a replayed or retried webhook dated the order at processing time and rewrote business history.
 *
 * Two properties: normalization is deterministic and carries the provider's own time; the projection prefers what we
 * persisted over what the provider claims.
 */
const mappings = createCommerceProviderEventMappings();

function paidEvent(payload: Record<string, unknown>) {
  return {
    orgId: "org-1",
    integrationId: "stripe",
    connectionId: "conn-1",
    providerEventId: "evt-1",
    eventType: "checkout.session.completed",
    payload: {
      payment_status: "paid",
      client_reference_id: "cart-1",
      payment_intent: "pi-1",
      amount_total: 2500,
      currency: "cad",
      ...payload,
    },
  };
}

function evidence(): CommerceEvidencePort & { appendRecord: ReturnType<typeof vi.fn> } {
  return {
    appendRecord: vi
      .fn()
      .mockResolvedValueOnce({ id: "order-record", recordedAt: new Date() })
      .mockResolvedValueOnce({ id: "payment-record", recordedAt: new Date() }),
    appendActivity: vi.fn().mockResolvedValue({ id: "activity-record", recordedAt: new Date() }),
    link: vi.fn().mockResolvedValue({ id: "link", createdAt: new Date() }),
  } as never;
}

function projectable(updatedAt: Date | null, paidAt: string | undefined) {
  return {
    orgId: "org-1",
    instance: {
      id: "machine-1",
      machineName: "cart",
      currentState: "paid",
      context: {
        orderRef: "order-1",
        paidAt,
        checkoutAmount: 2500,
        checkoutCurrency: "cad",
      },
      revision: 2,
      createdAt: new Date("2026-09-01T09:00:00.000Z"),
      updatedAt,
    },
    event: "PAYMENT_SUCCEEDED",
    fromState: "awaiting_payment",
    toState: "paid",
    params: { paymentRef: "pi-1", amount: 2500, currency: "cad" },
  } as never;
}

describe("payment event time", () => {
  it("carries the provider's own timestamp", () => {
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const normalized = mapping?.normalize(paidEvent({ created: 1_786_000_000 }));

    expect(normalized?.params.paidAt).toBe(new Date(1_786_000_000 * 1000).toISOString());
  });

  it("is deterministic: two normalizations of one event agree", () => {
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");
    const first = mapping?.normalize(paidEvent({ created: 1_786_000_000 }));
    const second = mapping?.normalize(paidEvent({ created: 1_786_000_000 }));

    // The old `new Date()` made these differ by however long the clock ticked between calls.
    expect(first?.params.paidAt).toBe(second?.params.paidAt);
  });

  it("omits the stamp when the payload has no time, rather than reading the clock", () => {
    const mapping = mappings.find((entry) => entry.eventType === "checkout.session.completed");

    expect(mapping?.normalize(paidEvent({}))?.params.paidAt).toBeUndefined();
  });
});

describe("order projection time", () => {
  it("prefers the persisted transition over the provider's stamp", async () => {
    const store = evidence();
    await createCommerceOrderProjector(store)(
      projectable(new Date("2026-09-02T10:00:00.000Z"), "2026-09-05T12:00:00.000Z"),
    );

    const [order] = store.appendRecord.mock.calls[0] as [{ occurredAt: Date }];

    // A replayed webhook carries a later claim; the row is what we actually recorded.
    expect(order.occurredAt.toISOString()).toBe("2026-09-02T10:00:00.000Z");
  });

  it("still accepts the stamp when no persisted time exists", async () => {
    const store = evidence();
    await createCommerceOrderProjector(store)(projectable(null, "2026-09-05T12:00:00.000Z"));

    const [order] = store.appendRecord.mock.calls[0] as [{ occurredAt: Date }];

    expect(order.occurredAt.toISOString()).toBe("2026-09-05T12:00:00.000Z");
  });
});
