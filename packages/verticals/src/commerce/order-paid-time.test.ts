import { describe, expect, it, vi } from "vitest";
import { type CommerceEvidencePort, createCommerceOrderProjector } from "./order-projection";

/**
 * VER-08: the projection preferred a context stamp over the persisted transition, so a replayed or retried webhook dated
 * the order at processing time and rewrote business history. The transition now wins, and the stamp is an explicit
 * fallback.
 *
 * (The normalization half — where the stamp comes from — is `payment-event-time.test.ts`.)
 */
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
      id: "aggregate-1",
      aggregateType: "cart",
      currentState: "paid",
      context: { orderRef: "order-1", paidAt, checkoutAmount: 2500, checkoutCurrency: "cad" },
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
