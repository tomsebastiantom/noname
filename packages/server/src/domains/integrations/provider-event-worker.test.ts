import {
  createCommerceOrderProjector,
  createCommerceProviderEventMappings,
  createCommerceStaticContribution,
} from "@noname/verticals/commerce";
import { cartAggregateType } from "@noname/verticals/commerce/aggregate-types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCutoverTestStack } from "../runtime/cutover-test-stack";
import type { ProviderEventReceiptStore } from "./provider-event-receipts";
import { processProviderEventJob } from "./provider-event-worker";
import type { ProviderEventMapping, ProviderForwardedEvent } from "./provider-events";

const { publish } = vi.hoisted(() => ({ publish: vi.fn(async () => undefined) }));
vi.mock("../../kernel/runtime/event-bus", () => ({ eventBus: { publish } }));

/**
 * The provider event worker, against the **production aggregate path**: the three engine-driven cases below used to build the
 * aggregate engine over the XState computer and register the commerce guard by hand; since the cutover (L31) the same cart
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
    aggregateInstanceId: "cart-1",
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
    aggregateType: "cart",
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
  aggregateInstanceId: string,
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
      client_reference_id: aggregateInstanceId,
      payment_intent: "pi-commerce-integration",
      payment_status: "paid",
      amount_total: 2500,
      currency: "cad",
      // The checkout capability's correlation metadata — what actually names the cart (the provider's own
      // `client_reference_id` is never read as an aggregate id; walk-d DEF-WD-1).
      metadata: { aggregateInstanceId },
      ...payload,
    },
  };
}

describe("Commerce payment provider integration", () => {
  it("maps delayed Stripe settlement through the worker, guarded aggregate, and order projection", async () => {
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
      definitions: [cartAggregateType],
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
      runtime: stack.engine,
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

  it("leaves unpaid completed sessions out of the paid aggregate state", async () => {
    const stack = await createCutoverTestStack({
      orgId: "tenant-a",
      definitions: [cartAggregateType],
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
      runtime: stack.engine,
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
      definitions: [cartAggregateType],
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
        runtime: stack.engine,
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
    const runtime = {
      transition: vi.fn(async () => {
        throw new Error("PAYMENT_SUCCEEDED rejected in paid state");
      }),
      getInstance: vi.fn(async () => paidCart()),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await processProviderEventJob(providerEvent, {
      runtime,
      mappings: [mapping],
      receipts,
      cart: CART,
    });

    expect(runtime.transition).toHaveBeenCalledWith("tenant-a", "cart-1", "PAYMENT_SUCCEEDED", {
      paymentRef: "pi-1",
    });
    expect(runtime.replayPersistedTransition).toHaveBeenCalledWith(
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
    const runtime = {
      transition: vi.fn(async () => {
        throw new Error("payment transition rejected");
      }),
      getInstance: vi.fn(async () => paidCart({ context: { paymentRef: "pi-other" } })),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await expect(
      processProviderEventJob(providerEvent, {
        runtime,
        mappings: [mapping],
        receipts,
        cart: CART,
      }),
    ).rejects.toThrow("payment transition rejected");

    expect(runtime.replayPersistedTransition).not.toHaveBeenCalled();
    expect(receipts.complete).not.toHaveBeenCalled();
    expect(receipts.fail).toHaveBeenCalledWith(providerEvent, "payment transition rejected");
  });

  it("never replays non-cart or non-paid states", async () => {
    const receipts = receiptStore();
    const runtime = {
      transition: vi.fn(async () => {
        throw new Error("rejected");
      }),
      getInstance: vi.fn(async () => paidCart({ currentState: "awaiting_payment" })),
      replayPersistedTransition: vi.fn(async () => true),
    };

    await expect(
      processProviderEventJob(providerEvent, {
        runtime,
        mappings: [mapping],
        receipts,
        cart: CART,
      }),
    ).rejects.toThrow("rejected");
    expect(runtime.replayPersistedTransition).not.toHaveBeenCalled();
  });
});

/**
 * walk-d DEF-WD-1, the second half: a provider event that names no aggregate must be a **completed no-op**.
 *
 * A paid form checkout is the real shape of this. `forms/adapters/integration-checkout.ts` opens the session through
 * `checkout.create`, so its `client_reference_id` is the **submission** id and its metadata names the form — never an
 * aggregate instance. Before the fix the commerce mapping adopted the client reference, the transition threw
 * `AggregateInstance not found: <submissionId>`, the receipt was marked `failed`, and BullMQ retried the delivery,
 * republishing `commerce.checkout.paid` once per attempt (walk-d saw 4×).
 */
const FORM_SUBMISSION_ID = "18ae8044-9040-4fdf-a4aa-0f0c5fe1437f";

/** The event Nango forwards for a paid form session, in the shape ingest hands the worker (the session object). */
function formCheckoutEvent(): ProviderForwardedEvent {
  return {
    orgId: "tenant-a",
    integrationId: "stripe",
    connectionId: "connection-1",
    providerEventId: "evt-form-checkout",
    eventType: "checkout.session.completed",
    occurredAt: "2026-12-09T07:20:21.582Z",
    payload: {
      id: "cs_test_form",
      payment_status: "paid",
      amount_total: 2500,
      currency: "usd",
      // The provider's own reference — the submission row, not a cart.
      client_reference_id: FORM_SUBMISSION_ID,
      // Everything the checkout.create binding stamped: the aggregate-event marker is present (it is set for every
      // session), yet no `aggregateInstanceId` metadata exists, so nothing names an aggregate instance.
      metadata: {
        aggregateEvent: "PAYMENT_SUCCEEDED",
        orderRef: FORM_SUBMISSION_ID,
        source: "form",
        formId: "eef693c0-2169-4863-93e6-d4ebf1040359",
        formVersion: "1",
        submissionId: FORM_SUBMISSION_ID,
      },
    },
  };
}

/**
 * The receipt store with the one behaviour the retry question turns on: `complete` is visible to the next `status`
 * call, exactly as the SQL store's `completed` row is (`provider-event-receipts.ts`).
 */
function retryAwareReceiptStore() {
  const statuses = new Map<string, "processing" | "completed" | "failed">();
  const keyOf = (event: ProviderForwardedEvent) =>
    `${event.connectionId}:${event.providerEventId ?? event.deliveryId ?? event.eventType}`;
  return {
    status: vi.fn(async (event: ProviderForwardedEvent) => statuses.get(keyOf(event)) ?? null),
    claim: vi.fn(async () => "claimed" as const),
    complete: vi.fn(async (event: ProviderForwardedEvent) => {
      statuses.set(keyOf(event), "completed");
    }),
    fail: vi.fn(async (event: ProviderForwardedEvent, _message: string) => {
      statuses.set(keyOf(event), "failed");
    }),
    deleteOlderThan: vi.fn(async () => 0),
  };
}

describe("a provider event that names no aggregate", () => {
  beforeEach(() => {
    publish.mockClear();
  });

  it("completes its receipt once, drives no transition and announces the payment exactly once", async () => {
    const receipts = retryAwareReceiptStore();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const runtime = {
      // The defect's exact failure: a transition on the submission id can only throw.
      transition: vi.fn(async () => {
        throw new Error(`AggregateInstance not found: ${FORM_SUBMISSION_ID}`);
      }),
      getInstance: vi.fn(async () => null),
      replayPersistedTransition: vi.fn(async () => false),
    };
    const deps = {
      runtime,
      mappings: createCommerceProviderEventMappings(),
      receipts,
      cart: CART,
    };

    await processProviderEventJob(formCheckoutEvent(), deps);
    // BullMQ delivers the same job again after a failed attempt. The first attempt completed the receipt, so the
    // retry finds it `completed` and returns before publishing anything a second time.
    await processProviderEventJob(formCheckoutEvent(), deps);

    expect(runtime.transition).not.toHaveBeenCalled();
    expect(runtime.getInstance).not.toHaveBeenCalled();
    expect(receipts.fail).not.toHaveBeenCalled();
    expect(receipts.complete).toHaveBeenCalledTimes(1);

    const published = publish.mock.calls.map(([name]) => String(name));
    expect(published.filter((name) => name === "commerce.checkout.paid")).toHaveLength(1);
    // No normalized event reached the bus: there is no aggregate to transition.
    expect(published).not.toContain("provider.event.normalized");
    // The paid fact still reached its subscribers — forms settles from it.
    const paid = publish.mock.calls.find(([name]) => name === "commerce.checkout.paid")?.[1];
    expect(paid).toMatchObject({
      orgId: "tenant-a",
      checkoutId: "cs_test_form",
      provider: "stripe",
      amountMinor: 2500,
      currency: "usd",
      paidAt: "2026-12-09T07:20:21.582Z",
    });

    // And the no-op is explained in the log rather than being silent.
    const noop = log.mock.calls
      .map(([line]) => String(line))
      .find((line) => line.includes("provider.event.no_aggregate"));
    expect(noop).toBeDefined();
    expect(JSON.parse(noop as string)).toMatchObject({
      level: "info",
      message: "provider.event.no_aggregate",
      integrationId: "stripe",
      connectionId: "connection-1",
      eventType: "checkout.session.completed",
      providerEventId: "evt-form-checkout",
      checkoutId: "cs_test_form",
    });
    log.mockRestore();
  });

  it("still transitions a cart event that carries the aggregate metadata", async () => {
    // The other half of the same fixture set: removing the fallback must not remove the cart path.
    const receipts = retryAwareReceiptStore();
    const transition = vi.fn(async () => paidCart());
    const runtime = {
      transition,
      getInstance: vi.fn(async () => paidCart()),
      replayPersistedTransition: vi.fn(async () => false),
    };

    await processProviderEventJob(stripeCheckoutEvent("cart-1", "checkout.session.completed", {}), {
      runtime,
      mappings: createCommerceProviderEventMappings(),
      receipts,
      cart: CART,
    });

    expect(transition).toHaveBeenCalledWith(
      "tenant-a",
      "cart-1",
      "PAYMENT_SUCCEEDED",
      expect.objectContaining({
        paymentRef: "pi-commerce-integration",
        amount: 2500,
        currency: "cad",
        paidAt: new Date(1_786_000_000 * 1000).toISOString(),
      }),
    );
    expect(receipts.complete).toHaveBeenCalledTimes(1);
    expect(receipts.fail).not.toHaveBeenCalled();
  });
});
