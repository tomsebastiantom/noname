import { describe, expect, it, vi } from "vitest";
import { createIntegrationFormCheckout } from "./adapters/integration-checkout";
import { COMMERCE_CHECKOUT_PAID_EVENT, FormEvents } from "./events";
import type { FormPaymentsService } from "./payments";
import { FORM_SETTLEMENT_EVENT, registerFormSettlementSubscriber } from "./settlement";

/**
 * The settlement seam's two failure modes, pinned.
 *
 * 1. The first version subscribed to `commerce.order.paid`, which is an **audiences activity type**, not a domain
 *    event. `subscribe()` takes any string, so the subscriber was never called and a paid form would have stayed
 *    `awaiting_payment` forever with no error anywhere. These tests keep the publisher's and subscriber's name in
 *    one constant and assert the exact value a commerce change must publish.
 * 2. `available()` is the publish gate's input: a lookup failure must read as "no provider", never as "yes".
 */

describe("settlement subscriber", () => {
  const payments = {
    settle: vi.fn(async () => null),
  } as unknown as FormPaymentsService & { settle: ReturnType<typeof vi.fn> };

  it("subscribes to the commerce event, not to the audiences activity type", () => {
    const subscribed: string[] = [];
    registerFormSettlementSubscriber({
      subscribe: (event, _handler) => {
        subscribed.push(String(event));
      },
      payments,
    });
    expect(subscribed).toEqual(["commerce.checkout.paid"]);
    expect(FORM_SETTLEMENT_EVENT).toBe(COMMERCE_CHECKOUT_PAID_EVENT);
    // The old, wrong name: an activity type that no `publish` call ever emits.
    expect(subscribed).not.toContain("commerce.order.paid");
    // And the form's own event is published by this domain, so it lives in FormEvents instead.
    expect(Object.values(FormEvents)).toContain("forms.payment_settled");
    expect(Object.values(FormEvents)).not.toContain("commerce.checkout.paid");
  });

  it("settles the row the event names, with the provider's amount", async () => {
    let handler: ((payload: unknown) => Promise<void>) | undefined;
    registerFormSettlementSubscriber({
      subscribe: (_event, h) => {
        handler = h as (payload: unknown) => Promise<void>;
      },
      payments,
    });
    if (!handler) throw new Error("no handler registered");
    await handler({
      orgId: "org-1",
      checkoutId: "cs_1",
      provider: "stripe",
      amountMinor: 2500,
      currency: "USD",
      paidAt: "2026-12-05T12:00:00.000Z",
    });
    expect(payments.settle).toHaveBeenCalledWith({
      orgId: "org-1",
      checkoutId: "cs_1",
      provider: "stripe",
      state: "paid",
      amountMinor: 2500,
      currency: "USD",
      paidAt: new Date("2026-12-05T12:00:00.000Z"),
    });
  });

  it("ignores an event that does not name a row, and reports a settlement failure without throwing", async () => {
    const errors: unknown[] = [];
    let handler: ((payload: unknown) => Promise<void>) | undefined;
    const failing = {
      settle: vi.fn(async () => {
        throw new Error("row vanished");
      }),
    } as unknown as FormPaymentsService;
    registerFormSettlementSubscriber({
      subscribe: (_event, h) => {
        handler = h as (payload: unknown) => Promise<void>;
      },
      payments: failing,
      onError: (error) => errors.push(error),
    });
    if (!handler) throw new Error("no handler registered");
    await handler({ orgId: "org-1" });
    expect(errors).toHaveLength(0);
    await handler({ orgId: "org-1", checkoutId: "cs_1" });
    expect(errors).toHaveLength(1);
  });
});

describe("the integration checkout adapter", () => {
  const calls: Array<{ orgId: string; operation: string; input: Record<string, unknown> }> = [];
  const adapter = createIntegrationFormCheckout({
    call: async (orgId, operation, input) => {
      calls.push({ orgId, operation, input: input as Record<string, unknown> });
      return { id: "cs_9", url: "https://pay.example/9" };
    },
    hasCheckoutIntegration: async () => true,
    origin: () => "https://shop.example",
  });

  it("creates a session through the checkout.create operation with the metadata a reconciliation needs", async () => {
    const session = await adapter.createSession({
      orgId: "org-1",
      formId: "11111111-1111-1111-1111-111111111111",
      formVersion: 2,
      submissionId: "22222222-2222-2222-2222-222222222222",
      amountMinor: 2500,
      currency: "USD",
      idempotencyKey: "form:2222:checkout",
    });
    expect(session).toEqual({
      provider: "stripe",
      checkoutId: "cs_9",
      redirectUrl: "https://pay.example/9",
    });
    expect(calls[0]?.operation).toBe("checkout.create");
    expect(calls[0]?.input).toMatchObject({
      amountMinor: 2500,
      currency: "USD",
      orderRef: "22222222-2222-2222-2222-222222222222",
      idempotencyKey: "form:2222:checkout",
      metadata: {
        source: "form",
        formId: "11111111-1111-1111-1111-111111111111",
        formVersion: "2",
        submissionId: "22222222-2222-2222-2222-222222222222",
      },
    });
    // The value the provider gets as its own reference is the submission id — and nothing in the session's metadata
    // names an aggregate instance, which is what makes the provider event complete as a no-op instead of transitioning
    // a cart (walk-d DEF-WD-1).
    expect(calls[0]?.input.aggregateInstanceId).toBe("22222222-2222-2222-2222-222222222222");
    expect(calls[0]?.input.metadata).not.toHaveProperty("aggregateInstanceId");
    // The success/cancel URLs are absolute and derived from the composition's origin, not from a visitor's input.
    expect(calls[0]?.input.successUrl).toBe(
      "https://shop.example/f/11111111-1111-1111-1111-111111111111/paid",
    );
  });

  it("answers `available` false when the lookup fails, so a paid form cannot publish on a broken probe", async () => {
    const broken = createIntegrationFormCheckout({
      call: async () => ({ id: "x", url: "y" }),
      hasCheckoutIntegration: async () => {
        throw new Error("integrations table down");
      },
    });
    expect(await broken.available("org-1")).toBe(false);
  });

  it("refuses a provider response it does not understand instead of storing a half-reference", async () => {
    const bad = createIntegrationFormCheckout({
      call: async () => ({ id: "cs_only" }),
      hasCheckoutIntegration: async () => true,
    });
    await expect(
      bad.createSession({
        orgId: "org-1",
        formId: "f",
        formVersion: 1,
        submissionId: "s",
        amountMinor: 1,
        currency: "USD",
        idempotencyKey: "k",
      }),
    ).rejects.toThrow(/invalid session/);
  });
});
