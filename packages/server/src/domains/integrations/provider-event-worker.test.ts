import {
  createCommerceOrderProjector,
  createCommerceProviderEventMappings,
  createCommerceStaticContribution,
} from "@noname/verticals/commerce";
import { cartMachineDefinition } from "@noname/verticals/commerce/machines";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCutoverTestStack } from "../machines/cutover-test-stack";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import { processProviderEventJob } from "./provider-event-worker";
import type { ProviderEventMapping, ProviderForwardedEvent } from "./provider-events";

const { publish } = vi.hoisted(() => ({ publish: vi.fn(async () => undefined) }));
vi.mock("../../kernel/runtime/event-bus", () => ({ eventBus: { publish } }));

/**
 * The provider event worker, against the **production machine path**: the three engine-driven cases below used to build the
 * machine engine over the XState computer and register the commerce guard by hand; since the cutover (L31) the same cart
 * transition is computed by the instance's published workflow document, and the guard is the condition inside it. The
 * worker itself is unchanged — this file is its gate, not the computer's (`cutover-money-path.test.ts` owns the cutover's).
 */

const providerEvent: ProviderForwardedEvent = {
  orgId: "tenant-a",
  integrationId: "stripe",
  connectionId: "connection-1",
  providerEventId: "evt-1",
  eventType: "checkout.session.completed",
  payload: {},
};

/** The vertical's own cart vocabulary: the tests use the real values rather than a hand-written pair. */
const CART = createCommerceStaticContribution().cart;

const mapping: ProviderEventMapping = {
  integrationId: "stripe",
  eventType: "checkout.session.completed",
  normalize: () => ({
    event: "PAYMENT_SUCCEEDED",
    machineInstanceId: "cart-1",
    params: { paymentRef: "pi-1" },
  }),
};

function receiptStore(): ProviderEventReceiptStore {
  return {
    claim: vi.fn(async () => "claimed"),
    status: async () => null,
    complete: vi.fn(async () => undefined),
    fail: vi.fn(async () => undefined),
  };
}

function paidCart(overrides: Record<string, unknown> = {}) {
  return {
    id: "cart-1",
    orgId: "tenant-a",
    machineName: "cart",
    currentState: "paid",
    context: { paymentRef: "pi-1" },
    createdAt: new Date(0),
    updatedAt: new Date(),
    ...overrides,
  };
}

/** The same snapshot every case uses: 25.00 CAD reserved, which the provider's callback must match. */
const CHECKOUT_SNAPSHOT = {
  schemaVersion: 1,
  currency: "CAD",
  minorUnitExponent: 2,
  totalMinor: 2500,
  lines: [],
  capturedAt: "2026-10-01T12:00:00.000Z",
};

/**
 * A cart waiting for its provider event: a **live instance** in `awaiting_payment` (the checkout capability put it there),
 * pinned to cart v1. The cutover does not migrate instances (RFC-006 D7) — it makes their next event execute v1's document.
 */
async function awaitingPaymentCart(
  stack: Awaited<ReturnType<typeof createCutoverTestStack>>,
  context: Record<string, unknown>,
) {
  return stack.storage.createInstance("tenant-a", "cart", "awaiting_payment", context, 1);
}

function stripeCheckoutEvent(
  machineInstanceId: string,
  eventType: string,
  payload: Record<string, unknown>,
): ProviderForwardedEvent {
  return {
    orgId: "tenant-a",
    integrationId: "stripe",
    connectionId: "connection-1",
    providerEventId: `evt-${eventType}`,
    eventType,
    // Ingress stamps the provider's own time on the event (VER-08); the payload keeps its data object.
    occurredAt: new Date(1_786_000_000 * 1000).toISOString(),
    payload: {
      client_reference_id: machineInstanceId,
      payment_intent: "pi-commerce-integration",
      payment_status: "paid",
      amount_total: 2500,
      currency: "cad",
      metadata: {},
      ...payload,
    },
  };
}

describe("Commerce payment provider integration", () => {
  it("maps delayed Stripe settlement through the worker, guarded machine, and order projection", async () => {
    let recordNumber = 0;
    const evidence = {
      appendRecord: vi.fn(async (input: { type: string }) => ({
        id: `record-${++recordNumber}-${input.type}`,
        recordedAt: new Date(),
      })),
      appendActivity: vi.fn(async () => ({
        id: "activity-payment-success",
        recordedAt: new Date(),
      })),
      link: vi.fn(async () => ({ id: "evidence-link", createdAt: new Date() })),
    };
    const stack = await createCutoverTestStack({
      orgId: "tenant-a",
      definitions: [cartMachineDefinition],
      hooks: { onTransitionComplete: createCommerceOrderProjector(evidence) },
    });
    const cart = await awaitingPaymentCart(stack, {
      ownerUserId: "user-1",
      orderRef: "order:integration-1",
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
      checkoutSnapshot: CHECKOUT_SNAPSHOT,
    });
    const receipts = receiptStore();
    const event = stripeCheckoutEvent(cart.id, "checkout.session.async_payment_succeeded", {});

    await processProviderEventJob(event, {
      machines: stack.engine,
      mappings: createCommerceProviderEventMappings(),
      receipts,
      cart: CART,
    });

    const paid = await stack.engine.getInstance("tenant-a", cart.id);
    expect(paid).toMatchObject({
      currentState: "paid",
      revision: 2,
      context: {
        paymentRef: "pi-commerce-integration",
        amount: 2500,
        currency: "cad",
        paidAt: new Date(1_786_000_000 * 1000).toISOString(),
      },
    });
    expect(evidence.appendRecord).toHaveBeenCalledTimes(2);
    expect(evidence.appendRecord).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: "commerce.order.created",
        subjectId: "order:integration-1",
        data: expect.objectContaining({ amountMinor: 2500, currency: "CAD" }),
      }),
    );
    expect(evidence.appendRecord).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: "commerce.payment.receipt",
        subjectId: "pi-commerce-integration",
        data: expect.objectContaining({ status: "succeeded", amountMinor: 2500 }),
      }),
    );
    expect(evidence.appendActivity).toHaveBeenCalledTimes(1);
    expect(evidence.link).toHaveBeenCalledTimes(2);
    expect(receipts.complete).toHaveBeenCalledWith(event);
    expect(receipts.fail).not.toHaveBeenCalled();
  });

  it("leaves unpaid completed sessions out of the paid machine state", async () => {
    const stack = await createCutoverTestStack({
      orgId: "tenant-a",
      definitions: [cartMachineDefinition],
    });
    const cart = await awaitingPaymentCart(stack, {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
      checkoutSnapshot: CHECKOUT_SNAPSHOT,
    });
    const receipts = receiptStore();
    const event = stripeCheckoutEvent(cart.id, "checkout.session.completed", {
      payment_status: "unpaid",
    });

    await processProviderEventJob(event, {
      machines: stack.engine,
      mappings: createCommerceProviderEventMappings(),
      receipts,
      cart: CART,
    });

    expect((await stack.engine.getInstance("tenant-a", cart.id))?.currentState).toBe(
      "awaiting_payment",
    );
    expect(receipts.complete).toHaveBeenCalledWith(event);
    expect(receipts.fail).not.toHaveBeenCalled();
  });

  it("keeps mismatched settled callbacks retryable without paying the order", async () => {
    const stack = await createCutoverTestStack({
      orgId: "tenant-a",
      definitions: [cartMachineDefinition],
    });
    const cart = await awaitingPaymentCart(stack, {
      checkoutAmount: 2500,
      checkoutCurrency: "CAD",
      checkoutSnapshot: CHECKOUT_SNAPSHOT,
    });
    const receipts = receiptStore();
    const event = stripeCheckoutEvent(cart.id, "checkout.session.completed", {
      amount_total: 2499,
    });

    await expect(
      processProviderEventJob(event, {
        machines: stack.engine,
        mappings: createCommerceProviderEventMappings(),
        receipts,
        cart: CART,
      }),
    ).rejects.toThrow("Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment");

    expect((await stack.engine.getInstance("tenant-a", cart.id))?.currentState).toBe(
      "awaiting_payment",
    );
    expect(receipts.complete).not.toHaveBeenCalled();
    expect(receipts.fail).toHaveBeenCalledWith(event, expect.any(String));
  });
});

describe("provider event worker post-persistence recovery", () => {
  beforeEach(() => {
    publish.mockClear();
  });

  it("replays a correlated paid-cart hook and completes the provider receipt", async () => {
    const receipts = receiptStore();
    const machines = {
      transition: vi.fn(async () => {
        throw new Error("PAYMENT_SUCCEEDED rejected in paid state");
      }),
      getInstance: vi.fn(async () => paidCart()),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await processProviderEventJob(providerEvent, {
      machines,
      mappings: [mapping],
      receipts,
      cart: CART,
    });

    expect(machines.transition).toHaveBeenCalledWith("tenant-a", "cart-1", "PAYMENT_SUCCEEDED", {
      paymentRef: "pi-1",
    });
    expect(machines.replayPersistedTransition).toHaveBeenCalledWith(
      "tenant-a",
      "cart-1",
      "PAYMENT_SUCCEEDED",
      { paymentRef: "pi-1" },
      "paid",
      "awaiting_payment",
    );
    expect(receipts.complete).toHaveBeenCalledWith(providerEvent);
    expect(receipts.fail).not.toHaveBeenCalled();
  });

  it("does not replay an unrelated paid cart and leaves the receipt retryable", async () => {
    const receipts = receiptStore();
    const machines = {
      transition: vi.fn(async () => {
        throw new Error("payment transition rejected");
      }),
      getInstance: vi.fn(async () => paidCart({ context: { paymentRef: "pi-other" } })),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await expect(
      processProviderEventJob(providerEvent, {
        machines,
        mappings: [mapping],
        receipts,
        cart: CART,
      }),
    ).rejects.toThrow("payment transition rejected");

    expect(machines.replayPersistedTransition).not.toHaveBeenCalled();
    expect(receipts.complete).not.toHaveBeenCalled();
    expect(receipts.fail).toHaveBeenCalledWith(providerEvent, "payment transition rejected");
  });

  it("never replays non-cart or non-paid states", async () => {
    const receipts = receiptStore();
    const machines = {
      transition: vi.fn(async () => {
        throw new Error("rejected");
      }),
      getInstance: vi.fn(async () => paidCart({ currentState: "awaiting_payment" })),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await expect(
      processProviderEventJob(providerEvent, {
        machines,
        mappings: [mapping],
        receipts,
        cart: CART,
      }),
    ).rejects.toThrow("rejected");
    expect(machines.replayPersistedTransition).not.toHaveBeenCalled();
  });
});
