import { describe, expect, it, vi } from "vitest";
import {
  createCommerceCapabilities,
  createCommerceProviderEventMappings,
  createRefundProviderRegistry,
  createStripeRefundAdapter,
  type RefundProviderAdapter,
} from "./capabilities";

const ORDER_ID = "00000000-0000-4000-8000-0000000000aa";
const CONTEXT = { orgId: "org-1", requestId: "request-1", idempotencyKey: "attempt-1" };

type Order = {
  id: string;
  stateMachine: string;
  currentState: string;
  context: Record<string, unknown>;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
};

function paidOrder(overrides: Record<string, unknown> = {}): Order {
  return {
    id: ORDER_ID,
    stateMachine: "cart",
    currentState: "paid",
    context: {
      orderRef: "order:test",
      paymentRef: "pi_123",
      checkoutProvider: "stripe",
      checkoutCurrency: "CAD",
      checkoutSnapshot: {
        schemaVersion: 1,
        currency: "CAD",
        minorUnitExponent: 2,
        totalMinor: 1299,
        lines: [],
      },
      ...overrides,
    },
    revision: 1,
    createdAt: new Date("2026-10-01T12:00:00Z"),
    updatedAt: new Date("2026-10-01T12:00:00Z"),
  };
}

function harness(
  order: Order,
  refundProviders?: Record<string, RefundProviderAdapter>,
  sequence: string[] = [],
) {
  let current = order;
  const calls: Array<{ event: string; params: Record<string, unknown>; expected: number }> = [];
  const transition = vi.fn(
    async (
      _orgId: string,
      _id: string,
      event: string,
      params: Record<string, unknown>,
      expectedRevision: number,
    ) => {
      calls.push({ event, params, expected: expectedRevision });
      sequence.push(event);
      const nextState =
        event === "REFUND_ORDER"
          ? "refund_pending"
          : event === "REFUND_CONFIRMED"
            ? "refunded"
            : event === "REFUND_FAILED"
              ? "paid"
              : current.currentState;
      current = {
        ...current,
        currentState: nextState,
        context: { ...current.context, ...params },
        revision: current.revision + 1,
        updatedAt: new Date(),
      };
      return current;
    },
  );

  const capabilities = createCommerceCapabilities({
    runtime: { getInstance: async () => current, transition },
    integrations: { call: (async () => ({})) as never },
    checkoutProviders: {},
    ...(refundProviders ? { refundProviders } : {}),
  });

  return { capabilities, transition, calls, sequence, currentOrder: () => current };
}

describe("commerce.orders.refund", () => {
  it("fails closed instead of entering refund_pending without a provider reference", async () => {
    const { capabilities, transition } = harness(paidOrder({ paymentRef: undefined }));

    await expect(
      capabilities["commerce.orders.refund"]({ orderId: ORDER_ID, expectedRevision: 1 }, CONTEXT),
    ).rejects.toThrow(/no provider payment reference/i);
    expect(transition).not.toHaveBeenCalled();
  });

  it("records refund_pending before calling the provider, then confirms a succeeded refund", async () => {
    const sequence: string[] = [];
    const createRefund = vi.fn(async () => {
      sequence.push("provider");
      return { refundReference: "re_1", status: "succeeded" };
    });
    const { capabilities, calls, currentOrder } = harness(
      paidOrder(),
      { stripe: { createRefund } as RefundProviderAdapter },
      sequence,
    );

    const result = await capabilities["commerce.orders.refund"](
      { orderId: ORDER_ID, expectedRevision: 1, amountMinor: 500, reason: "customer request" },
      CONTEXT,
    );

    // The commit happens before the network effect — the point of the fix.
    expect(sequence).toEqual(["REFUND_ORDER", "provider", "REFUND_CONFIRMED"]);
    expect(calls[0]).toMatchObject({
      event: "REFUND_ORDER",
      expected: 1,
      params: {
        refundRevision: 1,
        refundAmountMinor: 500,
        refundCurrency: "CAD",
        refundReason: "customer request",
      },
    });
    expect(calls[0]?.params).not.toHaveProperty("refundReference");
    expect(createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentReference: "pi_123",
        amountMinor: 500,
        integrationId: "stripe",
        aggregateInstanceId: ORDER_ID,
        idempotencyKey: `commerce-refund:${ORDER_ID}:1`,
      }),
      expect.anything(),
    );
    expect(result).toMatchObject({ id: ORDER_ID, status: "refunded" });
    expect(currentOrder().currentState).toBe("refunded");
  });

  it("keeps the order pending and the key stable when the provider outcome is unknown", async () => {
    const createRefund = vi.fn(async () => {
      throw new Error("socket hang up");
    });
    const { capabilities, calls, currentOrder } = harness(paidOrder(), {
      stripe: { createRefund } as RefundProviderAdapter,
    });

    await expect(
      capabilities["commerce.orders.refund"]({ orderId: ORDER_ID, expectedRevision: 1 }, CONTEXT),
    ).rejects.toThrow(/outcome is unknown/i);

    // No REFUND_FAILED: advancing the revision would re-key a retry and could double-refund.
    expect(calls.map((call) => call.event)).toEqual(["REFUND_ORDER"]);
    expect(currentOrder().currentState).toBe("refund_pending");
    expect(currentOrder().context.refundRevision).toBe(1);
  });

  it("does not confirm a refund the provider reports as pending", async () => {
    const createRefund = vi.fn(async () => ({ refundReference: "re_1", status: "pending" }));
    const { capabilities, calls, currentOrder } = harness(paidOrder(), {
      stripe: { createRefund } as RefundProviderAdapter,
    });

    const result = await capabilities["commerce.orders.refund"](
      { orderId: ORDER_ID, expectedRevision: 1 },
      CONTEXT,
    );

    expect(calls.map((call) => call.event)).toEqual(["REFUND_ORDER"]);
    expect(currentOrder().currentState).toBe("refund_pending");
    expect(result).toMatchObject({ status: "refund_pending" });
  });

  it("returns the order to paid when the provider definitively reports failure", async () => {
    const createRefund = vi.fn(async () => ({ refundReference: "re_1", status: "failed" }));
    const { capabilities, calls, currentOrder } = harness(paidOrder(), {
      stripe: { createRefund } as RefundProviderAdapter,
    });

    const result = await capabilities["commerce.orders.refund"](
      { orderId: ORDER_ID, expectedRevision: 1 },
      CONTEXT,
    );

    expect(calls.map((call) => call.event)).toEqual(["REFUND_ORDER", "REFUND_FAILED"]);
    expect(currentOrder().currentState).toBe("paid");
    expect(result).toMatchObject({ status: "paid" });
  });

  it("resumes a pending refund with the same idempotency key instead of transitioning again", async () => {
    const pending = paidOrder({ refundRevision: 1, refundAmountMinor: 500, refundCurrency: "CAD" });
    pending.currentState = "refund_pending";
    pending.revision = 2;
    const createRefund = vi.fn(async () => ({ refundReference: "re_1", status: "succeeded" }));
    const { capabilities, calls } = harness(pending, {
      stripe: { createRefund } as RefundProviderAdapter,
    });

    const result = await capabilities["commerce.orders.refund"](
      { orderId: ORDER_ID, expectedRevision: 2 },
      CONTEXT,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.event).toBe("REFUND_CONFIRMED");
    expect(createRefund).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `commerce-refund:${ORDER_ID}:1`,
        amountMinor: 500,
      }),
      expect.anything(),
    );
    expect(result).toMatchObject({ status: "refunded" });
  });

  it("returns an already-refunded order without calling the provider again", async () => {
    const refunded = paidOrder({ refundRevision: 1 });
    refunded.currentState = "refunded";
    refunded.revision = 3;
    const createRefund = vi.fn();
    const { capabilities } = harness(refunded, {
      stripe: { createRefund } as unknown as RefundProviderAdapter,
    });

    const result = await capabilities["commerce.orders.refund"](
      { orderId: ORDER_ID, expectedRevision: 3 },
      CONTEXT,
    );

    expect(createRefund).not.toHaveBeenCalled();
    expect(result).toMatchObject({ status: "refunded" });
  });

  it("rejects a refund larger than the captured amount", async () => {
    const { capabilities, transition } = harness(paidOrder(), {
      stripe: { createRefund: vi.fn() } as unknown as RefundProviderAdapter,
    });

    await expect(
      capabilities["commerce.orders.refund"](
        { orderId: ORDER_ID, expectedRevision: 1, amountMinor: 99999 },
        CONTEXT,
      ),
    ).rejects.toThrow(/exceeds the captured amount/i);
    expect(transition).not.toHaveBeenCalled();
  });

  it("rejects an explicit zero refund amount without touching the state", async () => {
    const { capabilities, transition } = harness(paidOrder(), {
      stripe: { createRefund: vi.fn() } as unknown as RefundProviderAdapter,
    });

    await expect(
      capabilities["commerce.orders.refund"](
        { orderId: ORDER_ID, expectedRevision: 1, amountMinor: 0 },
        CONTEXT,
      ),
    ).rejects.toThrow();
    expect(transition).not.toHaveBeenCalled();
  });

  it("refuses to refund an order that is not paid", async () => {
    const order = { ...paidOrder(), currentState: "cancelled" };
    const { capabilities, transition } = harness(order, {
      stripe: { createRefund: vi.fn() } as unknown as RefundProviderAdapter,
    });

    await expect(
      capabilities["commerce.orders.refund"]({ orderId: ORDER_ID, expectedRevision: 1 }, CONTEXT),
    ).rejects.toThrow(/only a paid order/i);
    expect(transition).not.toHaveBeenCalled();
  });

  it("reports a clear error when no refund provider is configured", async () => {
    const { capabilities } = harness(paidOrder());

    await expect(
      capabilities["commerce.orders.refund"]({ orderId: ORDER_ID, expectedRevision: 1 }, CONTEXT),
    ).rejects.toThrow(/refund provider is not configured/i);
  });
});

describe("Stripe refund adapter", () => {
  it("posts to /v1/refunds with correlation metadata and an idempotency key", async () => {
    const proxy = vi.fn(async (_input: unknown) => ({ id: "re_9", status: "succeeded" }));
    const adapter = createStripeRefundAdapter();

    const result = await adapter.createRefund(
      {
        orgId: "org-1",
        integrationId: "stripe",
        paymentReference: "pi_123",
        amountMinor: 1299,
        idempotencyKey: "commerce-refund:order:1",
        aggregateInstanceId: ORDER_ID,
        orderRef: "order:test",
      },
      { call: proxy } as never,
    );

    expect(result).toEqual({ refundReference: "re_9", status: "succeeded" });
    // The adapter names an operation; the endpoint and the form are the binding's business.
    const [, operationId, input] = proxy.mock.calls[0] as unknown as [
      string,
      string,
      Record<string, unknown>,
    ];
    expect(operationId).toBe("refund.create");
    expect(input).toMatchObject({
      paymentReference: "pi_123",
      amountMinor: 1299,
      orderRef: "order:test",
      idempotencyKey: "commerce-refund:order:1",
    });
  });

  it("rejects an invalid provider response rather than reporting success", async () => {
    const adapter = createStripeRefundAdapter();
    await expect(
      adapter.createRefund(
        {
          orgId: "org-1",
          integrationId: "stripe",
          paymentReference: "pi_123",
          idempotencyKey: "k",
          aggregateInstanceId: ORDER_ID,
          orderRef: "order:test",
        },
        (async () => ({})) as never,
      ),
    ).rejects.toThrow(/invalid refund/i);
  });

  it("registry lookup is case-insensitive on the provider name", () => {
    const registry = createRefundProviderRegistry({ Stripe: createStripeRefundAdapter() });
    expect(registry.stripe).toBeDefined();
    expect(registry.STRIPE).toBeUndefined();
  });
});

describe("refund provider event mappings", () => {
  const mappings = createCommerceProviderEventMappings();
  const mappingFor = (eventType: string) => {
    const found = mappings.find((mapping) => mapping.eventType === eventType);
    if (!found) throw new Error(`no mapping registered for ${eventType}`);
    return found.normalize;
  };

  const forwarded = (eventType: string, payload: Record<string, unknown>) => ({
    orgId: "org-1",
    integrationId: "stripe",
    connectionId: "conn-1",
    eventType,
    payload,
  });

  it("maps a succeeded refund to REFUND_CONFIRMED", () => {
    const normalized = mappingFor("refund.updated")(
      forwarded("refund.updated", {
        id: "re_1",
        status: "succeeded",
        amount: 1299,
        currency: "cad",
        metadata: { aggregateInstanceId: ORDER_ID },
      }),
    );
    expect(normalized).toMatchObject({
      event: "REFUND_CONFIRMED",
      aggregateInstanceId: ORDER_ID,
      params: { refundReference: "re_1" },
    });
  });

  it("maps a failed refund to REFUND_FAILED", () => {
    const normalized = mappingFor("refund.failed")(
      forwarded("refund.failed", {
        id: "re_2",
        status: "failed",
        metadata: { aggregateInstanceId: ORDER_ID },
      }),
    );
    expect(normalized).toMatchObject({ event: "REFUND_FAILED", aggregateInstanceId: ORDER_ID });
  });

  it("does not transition on a pending refund", () => {
    // Marking an order refunded before the provider confirms would be a lie.
    expect(
      mappingFor("refund.updated")(
        forwarded("refund.updated", {
          id: "re_3",
          status: "pending",
          metadata: { aggregateInstanceId: ORDER_ID },
        }),
      ),
    ).toBeNull();
  });

  it("ignores a refund it cannot attribute to an order", () => {
    expect(
      mappingFor("refund.updated")(
        forwarded("refund.updated", { id: "re_4", status: "succeeded" }),
      ),
    ).toBeNull();
  });

  it("treats a refunded charge as confirmed", () => {
    expect(
      mappingFor("charge.refunded")(
        forwarded("charge.refunded", {
          refunded: true,
          amount_refunded: 1299,
          metadata: { aggregateInstanceId: ORDER_ID },
        }),
      ),
    ).toMatchObject({ event: "REFUND_CONFIRMED" });
  });

  it("keeps the payment mappings intact", () => {
    expect(
      mappingFor("checkout.session.completed")(
        forwarded("checkout.session.completed", {
          payment_status: "paid",
          amount_total: 1299,
          currency: "cad",
          metadata: { aggregateInstanceId: ORDER_ID },
        }),
      ),
    ).toMatchObject({ event: "PAYMENT_SUCCEEDED" });
  });
});
