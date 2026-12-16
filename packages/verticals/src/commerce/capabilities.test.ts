type CallOperation = (orgId: string, operationId: string, input: unknown) => Promise<unknown>;

import { describe, expect, it, vi } from "vitest";
import {
  COMMERCE_CAPABILITY_NAMES,
  createCommerceCapabilities,
  createCommerceContribution,
  createCommerceProviderEventMappings,
  createCommerceStateMachineGuards,
  createStripeCheckoutAdapter,
} from "./capabilities";
import { COMMERCE_PERMISSION_KEYS } from "./manifest";

const instanceId = "00000000-0000-4000-8000-000000000001";

describe("commerce checkout capability", () => {
  it("derives the provider amount from the server catalog and starts guest payment", async () => {
    let cart = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "active" as string,
      context: {
        guest: true,
        currency: "usd",
        items: [{ productId: "p1", quantity: 2, price: 1 }],
      },
      revision: 1,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    };
    const transition = vi.fn(
      async (
        _orgId: string,
        _id: string,
        event: string,
        params: Record<string, unknown>,
        _expectedRevision?: number,
      ) => {
        cart = {
          ...cart,
          currentState: event === "checkout_reserving" ? "checkout_pending" : "awaiting_payment",
          context: { ...cart.context, ...params },
          revision: cart.revision + 1,
          updatedAt: new Date(),
        };
        return cart;
      },
    );
    const proxyMock = vi.fn(async () => ({ id: "cs_1", url: "https://checkout.test/cs_1" }));
    const proxy = proxyMock as unknown as <T = unknown>(input: unknown) => Promise<T>;
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => cart,
        transition,
      },
      integrations: { call: proxy },
      catalog: {
        findByType: async () => [
          {
            data: { id: "p1", price: 12.5, currency: "USD", title: "Item One" },
            status: "published",
          },
        ],
      },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });

    const result = await capabilities["commerce.checkout"](
      { instanceId, integrationId: "stripe", metadata: { successUrl: "/success" } },
      { orgId: "org-1", requestId: "request-1", idempotencyKey: "attempt-1" },
    );

    expect(result).toEqual({
      provider: "stripe",
      externalCheckoutId: "cs_1",
      redirectUrl: "https://checkout.test/cs_1",
    });
    // The adapter names the operation and hands over minor units; the form encoding is the binding's test.
    const [, operationId, callInput] = proxyMock.mock.calls[0] as unknown as [
      string,
      string,
      { amountMinor?: number },
    ];
    expect(operationId).toBe("checkout.create");
    expect(callInput.amountMinor).toBe(2500);
    expect(transition).toHaveBeenCalledTimes(2);
    expect(transition).toHaveBeenNthCalledWith(
      1,
      "org-1",
      instanceId,
      "checkout_reserving",
      expect.objectContaining({
        checkoutProvider: "stripe",
        checkoutAmount: 2500,
        checkoutCurrency: "USD",
        orderRef: `order:${instanceId}`,
        checkoutOperationKey: `commerce-checkout:${instanceId}:1`,
        checkoutSnapshot: {
          schemaVersion: 1,
          currency: "USD",
          minorUnitExponent: 2,
          totalMinor: 2500,
          lines: [
            {
              productId: "p1",
              title: "Item One",
              quantity: 2,
              unitAmountMinor: 1250,
              lineAmountMinor: 2500,
            },
          ],
          capturedAt: expect.any(String),
        },
      }),
      1,
    );
    expect(transition).toHaveBeenNthCalledWith(
      2,
      "org-1",
      instanceId,
      "checkout_started",
      expect.objectContaining({
        checkoutId: "cs_1",
        checkoutUrl: "https://checkout.test/cs_1",
        checkoutProvider: "stripe",
      }),
      2,
    );
    const [, checkoutOperation, checkoutInput] = proxyMock.mock.calls[0] as unknown as [
      string,
      string,
      { idempotencyKey?: string },
    ];
    expect(checkoutOperation).toBe("checkout.create");
    expect(checkoutInput.idempotencyKey).toBe(`commerce-checkout:${instanceId}:1`);
  });

  it("reserves once under concurrent capability keys before creating a provider session", async () => {
    let cart = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "active" as string,
      context: { guest: true, currency: "CAD", items: [{ productId: "p1", quantity: 1 }] },
      revision: 1,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    };
    let catalogCalls = 0;
    let releaseCatalog: (() => void) | undefined;
    const bothCatalogCalls = new Promise<void>((resolve) => {
      releaseCatalog = resolve;
    });
    const transitions: string[] = [];
    const transition = vi.fn(
      async (
        _orgId: string,
        _id: string,
        event: string,
        params: Record<string, unknown>,
        expectedRevision?: number,
      ) => {
        if (expectedRevision !== cart.revision) throw new Error("stale revision");
        transitions.push(event);
        cart = {
          ...cart,
          currentState: event === "checkout_reserving" ? "checkout_pending" : "awaiting_payment",
          context: { ...cart.context, ...params },
          revision: cart.revision + 1,
          updatedAt: new Date(),
        };
        return cart;
      },
    );
    const proxy = vi.fn(async () => ({
      id: "cs_concurrent",
      url: "https://checkout.test/cs_concurrent",
    }));
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => cart,
        transition,
      },
      integrations: {
        call: proxy as unknown as CallOperation,
      },
      catalog: {
        findByType: async () => {
          catalogCalls += 1;
          if (catalogCalls === 2) releaseCatalog?.();
          await bothCatalogCalls;
          return [{ data: { id: "p1", price: 10, currency: "CAD" }, status: "published" }];
        },
      },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });
    const command = capabilities["commerce.checkout"];
    const results = await Promise.allSettled([
      command(
        { instanceId, integrationId: "stripe" },
        { orgId: "org-1", requestId: "concurrent-a", idempotencyKey: "concurrent-a" },
      ),
      command(
        { instanceId, integrationId: "stripe" },
        { orgId: "org-1", requestId: "concurrent-b", idempotencyKey: "concurrent-b" },
      ),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(transitions).toEqual(["checkout_reserving", "checkout_started"]);
    expect(proxy).toHaveBeenCalledTimes(1);
  });

  it("binds signed-in checkout to the stored cart owner", async () => {
    const proxy = vi.fn(async () => ({ id: "cs_owned", url: "https://checkout.test/cs_owned" }));
    let cart = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "active" as string,
      context: {
        ownerUserId: "account-1",
        guest: false,
        items: [{ productId: "p1", quantity: 1 }],
      },
      revision: 1,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    };
    const transition = vi.fn(
      async (
        _orgId: string,
        _id: string,
        event: string,
        params: Record<string, unknown>,
        _expectedRevision?: number,
      ) => {
        cart = {
          ...cart,
          currentState: event === "checkout_reserving" ? "checkout_pending" : "awaiting_payment",
          context: { ...cart.context, ...params },
          revision: cart.revision + 1,
          updatedAt: new Date(),
        };
        return cart;
      },
    );
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => cart,
        transition,
      },
      integrations: {
        call: proxy as unknown as CallOperation,
      },
      catalog: { findByType: async () => [{ data: { id: "p1", price: 12.5, currency: "USD" } }] },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });
    const checkout = capabilities["commerce.checkout"];
    const input = { instanceId, integrationId: "stripe" };

    await expect(
      checkout(input, {
        orgId: "org-1",
        actorId: "account-2",
        requestId: "request-1",
        idempotencyKey: "attempt-1",
      }),
    ).rejects.toThrow("Cart is not owned by authenticated user");
    expect(proxy).not.toHaveBeenCalled();

    await expect(
      checkout(input, {
        orgId: "org-1",
        actorId: "account-1",
        requestId: "request-2",
        idempotencyKey: "attempt-2",
      }),
    ).resolves.toMatchObject({ externalCheckoutId: "cs_owned" });
    expect(proxy).toHaveBeenCalledTimes(1);
  });

  it("rejects client currency reinterpretation and mixed-currency carts", async () => {
    const proxy = vi.fn(async () => ({ id: "cs_bad", url: "https://checkout.test/cs_bad" }));
    const create = (items: Array<{ productId: string; quantity: number }>, products: unknown[]) => {
      const cart = {
        id: instanceId,
        stateMachine: "cart",
        currentState: "active",
        context: { guest: true, currency: "USD", items },
        updatedAt: new Date(),
      };
      return createCommerceCapabilities({
        runtime: {
          getInstance: async () => cart,
          transition: vi.fn(async () => cart),
        },
        integrations: {
          call: proxy as unknown as CallOperation,
        },
        catalog: { findByType: async () => products as Array<{ data: Record<string, unknown> }> },
        checkoutProviders: { stripe: createStripeCheckoutAdapter() },
      });
    };
    const ctx = { orgId: "org-1", requestId: "req", idempotencyKey: "key" };

    await expect(
      create(
        [{ productId: "p1", quantity: 1 }],
        [{ data: { id: "p1", price: 2, currency: "CAD" }, status: "published" }],
      )["commerce.checkout"]({ instanceId, integrationId: "stripe" }, ctx),
    ).rejects.toThrow("Cart currency does not match trusted catalog pricing");
    await expect(
      create(
        [
          { productId: "p1", quantity: 1 },
          { productId: "p2", quantity: 1 },
        ],
        [
          { data: { id: "p1", price: 2, currency: "USD" }, status: "published" },
          { data: { id: "p2", price: 2, currency: "CAD" }, status: "published" },
        ],
      )["commerce.checkout"]({ instanceId, integrationId: "stripe" }, ctx),
    ).rejects.toThrow("A cart must contain products in one currency");
    expect(proxy).not.toHaveBeenCalled();
  });
});

describe("commerce order capabilities", () => {
  it("searches only currency-matched paid snapshots and returns fresh current state", async () => {
    const paid = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "paid",
      context: {
        orderRef: `order:${instanceId}`,
        paymentRef: "pi_order",
        paidAt: "2026-10-01T18:00:00.000Z",
        checkoutCurrency: "USD",
        checkoutSnapshot: {
          schemaVersion: 1,
          currency: "USD",
          minorUnitExponent: 2,
          totalMinor: 1234,
          lines: [
            {
              productId: "p1",
              title: "Item",
              quantity: 1,
              unitAmountMinor: 1234,
              lineAmountMinor: 1234,
            },
          ],
        },
      },
      revision: 2,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-02T12:00:00Z"),
    };
    const searchInstances = vi.fn(async () => ({ items: [paid], nextCursor: "next-page" }));
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => paid,
        transition: vi.fn(async () => paid),
        searchInstances,
      },
      integrations: { call: async <T>() => ({}) as T },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });

    await expect(
      capabilities["commerce.orders.search"](
        {
          search: "order",
          status: "paid",
          currency: "usd",
          createdAfter: "2026-10-01T00:00:00.000Z",
          createdBefore: "2026-10-03T00:00:00.000Z",
          cursor: "pc1.test.opaque-cursor",
          limit: 10,
        },
        { orgId: "org-1", requestId: "query-1", idempotencyKey: "query-1" },
      ),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          id: instanceId,
          orderRef: `order:${instanceId}`,
          status: "paid",
          paymentStatus: "paid",
          fulfillmentStatus: "unfulfilled",
          amountMinor: 1234,
          currency: "USD",
          minorUnitExponent: 2,
          revision: 2,
          createdAt: "2026-10-01T18:00:00.000Z",
        }),
      ],
      nextCursor: "next-page",
    });
    expect(searchInstances).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({
        stateMachine: "cart",
        states: ["paid"],
        contextAnyOf: { checkoutCurrency: ["USD", "usd"] },
        searchContextFields: ["orderRef", "paymentRef"],
        contextDateField: "paidAt",
        contextDateAfter: new Date("2026-10-01T00:00:00.000Z"),
        contextDateBefore: new Date("2026-10-03T00:00:00.000Z"),
        cursor: "pc1.test.opaque-cursor",
        limit: 10,
      }),
    );
  });

  it("uses revisioned XState commands and recovers a matching persisted command", async () => {
    let current = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "paid" as string,
      context: {
        orderRef: `order:${instanceId}`,
        checkoutSnapshot: {
          schemaVersion: 1,
          currency: "CAD",
          minorUnitExponent: 2,
          totalMinor: 1000,
          lines: [],
        },
      },
      revision: 2,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    };
    const transition = vi.fn(async (_orgId, _id, _event, _params, expectedRevision) => {
      expect(expectedRevision).toBe(2);
      current = { ...current, currentState: "cancelled", revision: 3 };
      return current;
    });
    const replayPersistedTransition = vi.fn(async () => true);
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => current,
        transition,
        searchInstances: async () => ({ items: [], nextCursor: null }),
        replayPersistedTransition,
      },
      integrations: { call: async <T>() => ({}) as T },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });
    const context = {
      orgId: "org-1",
      actorId: "staff-1",
      requestId: "command-1",
      idempotencyKey: "cancel-key",
    };

    await expect(
      capabilities["commerce.orders.cancel"](
        { orderId: instanceId, expectedRevision: 2, reason: "Customer request" },
        context,
      ),
    ).resolves.toMatchObject({ status: "cancelled", revision: 3 });
    expect(transition).toHaveBeenCalledWith(
      "org-1",
      instanceId,
      "CANCEL_ORDER",
      expect.objectContaining({
        actorId: "staff-1",
        reason: "Customer request",
        operationId: "cancel-key",
      }),
      2,
    );

    await expect(
      capabilities["commerce.orders.cancel"](
        { orderId: instanceId, expectedRevision: 2, reason: "Customer request" },
        context,
      ),
    ).resolves.toMatchObject({ status: "cancelled", revision: 3 });
    expect(replayPersistedTransition).toHaveBeenCalled();
    expect(transition).toHaveBeenCalledTimes(1);
  });

  it("returns immutable order and payment evidence through authorized order detail", async () => {
    const paid = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "paid",
      context: {
        orderRef: `order:${instanceId}`,
        paymentRef: "pi_order",
        checkoutSnapshot: {
          schemaVersion: 1,
          currency: "CAD",
          minorUnitExponent: 2,
          totalMinor: 500,
          lines: [],
        },
      },
      revision: 2,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:30:00Z"),
    };
    const evidence = {
      appendRecord: vi.fn(async () => ({ id: "new-record", recordedAt: new Date() })),
      appendActivity: vi.fn(async () => ({ id: "new-activity", recordedAt: new Date() })),
      link: vi.fn(async () => ({ id: "new-link", createdAt: new Date() })),
      listRecords: vi.fn(async ({ subjectId }: { subjectId?: string }) => [
        {
          id: subjectId === "pi_order" ? "payment-record" : "order-record",
          type: subjectId === "pi_order" ? "commerce.payment.receipt" : "commerce.order.cancelled",
          subjectId: subjectId ?? "order:unknown",
          data: { reason: "Customer request" },
          recordedAt: new Date("2026-10-02T12:00:00Z"),
        },
      ]),
      listLinks: vi.fn(async () => [{ id: "link-1", relation: "caused_by" }]),
    };
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => paid,
        transition: vi.fn(async () => paid),
      },
      integrations: { call: async <T>() => ({}) as T },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
      evidence,
    });

    await expect(
      capabilities["commerce.orders.get"](
        { orderId: instanceId },
        { orgId: "org-1", requestId: "detail", idempotencyKey: "detail" },
      ),
    ).resolves.toMatchObject({
      detailCompleteness: "complete",
      evidenceRecords: [
        { id: "order-record", type: "commerce.order.cancelled" },
        { id: "payment-record", type: "commerce.payment.receipt" },
      ],
      evidenceLinks: [
        { recordId: "order-record", relation: "caused_by" },
        { recordId: "payment-record", relation: "caused_by" },
      ],
    });
  });

  it("registers separate read and manage capability policies on the existing handler map", () => {
    const contribution = createCommerceContribution({
      runtime: {
        getInstance: async () => null,
        transition: vi.fn(async () => null as never),
        searchInstances: async () => ({ items: [], nextCursor: null }),
      },
      integrations: { call: async <T>() => ({}) as T },
    });

    expect(contribution.capabilities["commerce.orders.search"]).toMatchObject({
      kind: "query",
      permission: COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      extension: "commerce",
    });
    expect(contribution.capabilities["commerce.orders.cancel"]).toMatchObject({
      kind: "command",
      permission: COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
      extension: "commerce",
      authorize: expect.any(Function),
    });
  });

  /**
   * F3: the MCP tool surface reads the descriptor, not a separate catalogue. Each capability must
   * publish an object-rooted input schema generated from the same Zod object its handler parses —
   * so a renamed or re-bounded field reaches the agent-facing schema with no second edit.
   */
  it("publishes an MCP tool descriptor whose schema is the handler's own input schema", () => {
    const contribution = createCommerceContribution({
      runtime: {
        getInstance: async () => null,
        transition: vi.fn(async () => null as never),
        searchInstances: async () => ({ items: [], nextCursor: null }),
      },
      integrations: { call: async <T>() => ({}) as T },
    });

    for (const name of COMMERCE_CAPABILITY_NAMES) {
      const tool = contribution.capabilities[name].tool;
      expect(tool, `${name} has no MCP tool descriptor`).toBeDefined();
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.description?.trim().length).toBeGreaterThan(0);
    }

    const orderSearch = contribution.capabilities["commerce.orders.search"].tool;
    expect(orderSearch?.inputSchema).toMatchObject({
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50, default: 25 },
        status: { type: "string" },
      },
    });
    // The capability's own bound, not a hand-written copy: 50 is what `orderSearchInput` parses.
    const cancel = contribution.capabilities["commerce.orders.cancel"].tool;
    expect(cancel?.inputSchema).toMatchObject({
      type: "object",
      required: ["orderId", "expectedRevision", "reason"],
      properties: { reason: { type: "string", minLength: 3, maxLength: 500 } },
    });
  });

  /**
   * The reserve gate looks up an item, so it must parse only the identifier: requiring the full
   * input there turned a missing `quantity` (the handler's 400) into a 404 before the handler ran.
   */
  it("gates inventory reserve on the item identity only", async () => {
    const contribution = createCommerceContribution({
      runtime: {
        getInstance: async () =>
          ({
            id: "item-1",
            stateMachine: "inventory_reservation",
            currentState: "available",
            context: {},
            revision: 1,
          }) as never,
        transition: vi.fn(async () => null as never),
        searchInstances: async () => ({ items: [], nextCursor: null }),
      },
      integrations: { call: async <T>() => ({}) as T },
    });
    const authorize = contribution.capabilities["commerce.inventory.reserve"].authorize;
    expect(authorize).toBeDefined();
    await expect(
      authorize?.({ itemId: "item-1" }, { orgId: "org-1", requestId: "r", idempotencyKey: "k" }),
    ).resolves.toBe(true);
  });
});

describe("commerce payment transition guard", () => {
  it("requires provider amount and currency to match the reserved snapshot", () => {
    const guard = createCommerceStateMachineGuards()["commerce.payment.matches-checkout"];
    const instance = {
      context: {
        checkoutSnapshot: {
          schemaVersion: 1,
          currency: "CAD",
          minorUnitExponent: 2,
          totalMinor: 2500,
          lines: [],
          capturedAt: "2026-10-06T16:00:00.000Z",
        },
      },
    };

    expect(guard({ instance, params: { amount: 2500, currency: "cad" } }).passed).toBe(true);
    expect(guard({ instance, params: { amount: 2499, currency: "cad" } }).passed).toBe(false);
    expect(guard({ instance, params: { amount: 2500, currency: "usd" } }).passed).toBe(false);
  });
});

describe("commerce provider event mappings", () => {
  it("normalizes success and failure events without trusting provider org claims", () => {
    const mappings = createCommerceProviderEventMappings();
    const success = mappings[0]?.normalize({
      orgId: "org-1",
      integrationId: "stripe",
      connectionId: "connection-1",
      providerEventId: "evt-success",
      eventType: "checkout.session.completed",
      payload: {
        client_reference_id: instanceId,
        payment_intent: "pi_1",
        payment_status: "paid",
        metadata: { aggregateInstanceId: instanceId },
      },
    });
    const failure = mappings[1]?.normalize({
      orgId: "org-1",
      integrationId: "stripe",
      connectionId: "connection-1",
      providerEventId: "evt-failure",
      eventType: "checkout.session.async_payment_failed",
      payload: {
        client_reference_id: instanceId,
        payment_status: "failed",
        metadata: { aggregateInstanceId: instanceId },
      },
    });

    expect(success?.event).toBe("PAYMENT_SUCCEEDED");
    expect(success?.aggregateInstanceId).toBe(instanceId);
    expect(failure?.event).toBe("PAYMENT_FAILED");
    expect(failure?.aggregateInstanceId).toBe(instanceId);

    const unpaidCompleted = mappings[0]?.normalize({
      orgId: "org-1",
      integrationId: "stripe",
      connectionId: "connection-1",
      providerEventId: "evt-unpaid",
      eventType: "checkout.session.completed",
      payload: {
        client_reference_id: instanceId,
        payment_status: "unpaid",
        metadata: { aggregateInstanceId: instanceId },
      },
    });
    const delayedSuccess = mappings
      .find((mapping) => mapping.eventType === "checkout.session.async_payment_succeeded")
      ?.normalize({
        orgId: "org-1",
        integrationId: "stripe",
        connectionId: "connection-1",
        providerEventId: "evt-async-success",
        eventType: "checkout.session.async_payment_succeeded",
        payload: {
          client_reference_id: instanceId,
          payment_status: "paid",
          amount_total: 2500,
          currency: "cad",
          metadata: { aggregateInstanceId: instanceId },
        },
      });
    expect(unpaidCompleted).toBeNull();
    expect(delayedSuccess?.event).toBe("PAYMENT_SUCCEEDED");
  });

  /**
   * walk-d DEF-WD-1: the provider's own reference is not a state machine id.
   *
   * Every hosted checkout the form adapter opens puts the **submission** id in `client_reference_id` (the provider's
   * documented slot for "an identifier"), with no state machine metadata. The mapping used to adopt that value, so the
   * worker transitioned a cart instance that never existed, failed the receipt and retried the delivery — republishing
   * `commerce.checkout.paid` four times for one payment. All four payment/refund mappings must answer null for such an
   * event; only explicit correlation metadata may name a state machine instance.
   */
  it("never infers a state machine instance from the provider's own client reference", () => {
    const mappings = createCommerceProviderEventMappings();
    const formSessionPayload = {
      id: "cs_test_form",
      client_reference_id: "18ae8044-9040-4fdf-a4aa-0f0c5fe1437f",
      payment_intent: "pi_form",
      payment_status: "paid",
      status: "succeeded",
      refunded: true,
      amount_refunded: 2500,
      amount_total: 2500,
      currency: "usd",
      // The Stripe binding stamps the state machine event on every checkout session, including a form's; the marker alone
      // must not produce a transition either.
      metadata: {
        aggregateEvent: "PAYMENT_SUCCEEDED",
        orderRef: "18ae8044-9040-4fdf-a4aa-0f0c5fe1437f",
        source: "form",
        formId: "eef693c0-2169-4863-93e6-d4ebf1040359",
        formVersion: "1",
        submissionId: "18ae8044-9040-4fdf-a4aa-0f0c5fe1437f",
      },
    };
    const normalized = mappings.map((mapping) =>
      mapping.normalize({
        orgId: "org-1",
        integrationId: "stripe",
        connectionId: "connection-1",
        providerEventId: `evt-${mapping.eventType}`,
        eventType: mapping.eventType,
        payload: formSessionPayload,
      }),
    );
    expect(normalized).toEqual(mappings.map(() => null));

    // And the same event maps once the session carries the state machine metadata commerce sets at checkout.
    const withStateMachine = mappings[0]?.normalize({
      orgId: "org-1",
      integrationId: "stripe",
      connectionId: "connection-1",
      providerEventId: "evt-cart",
      eventType: "checkout.session.completed",
      payload: {
        ...formSessionPayload,
        metadata: { ...formSessionPayload.metadata, aggregateInstanceId: instanceId },
      },
    });
    expect(withStateMachine).toMatchObject({
      event: "PAYMENT_SUCCEEDED",
      aggregateInstanceId: instanceId,
    });
  });

  it("normalizes a second provider fixture through the same contract", () => {
    const mappings = createCommerceProviderEventMappings({
      integrationId: "adyen",
      successEventType: "payment.completed",
      failureEventType: "payment.failed",
    });
    const success = mappings[0]?.normalize({
      orgId: "org-1",
      integrationId: "adyen",
      connectionId: "connection-adyen",
      providerEventId: "adyen-success",
      eventType: "payment.completed",
      payload: {
        metadata: { aggregate_instance_id: instanceId },
        payment_reference: "adyen-payment-1",
        amount: 2500,
        currency: "cad",
      },
    });
    const failure = mappings[1]?.normalize({
      orgId: "org-1",
      integrationId: "adyen",
      connectionId: "connection-adyen",
      providerEventId: "adyen-failure",
      eventType: "payment.failed",
      payload: {
        metadata: { aggregate_instance_id: instanceId },
        status: "refused",
        currency: "cad",
      },
    });

    expect(success).toMatchObject({
      event: "PAYMENT_SUCCEEDED",
      aggregateInstanceId: instanceId,
      params: { paymentRef: "adyen-payment-1", amount: 2500, currency: "cad" },
    });
    expect(failure).toMatchObject({
      event: "PAYMENT_FAILED",
      aggregateInstanceId: instanceId,
      params: { reason: "refused", currency: "cad" },
    });
  });

  it("takes the snapshot's timestamp from the injected clock (VER-08)", async () => {
    // The clock is an input, not the process: this is what lets a replay reproduce "when" instead of stamping the wall clock again.
    let cart = {
      id: instanceId,
      stateMachine: "cart",
      currentState: "active" as string,
      context: {
        guest: true,
        currency: "usd",
        items: [{ productId: "p1", quantity: 1, price: 1 }],
      },
      revision: 1,
      createdAt: new Date("2026-10-01T12:00:00Z"),
      updatedAt: new Date("2026-10-01T12:00:00Z"),
    };
    const transition = vi.fn(
      async (_orgId: string, _id: string, event: string, params: Record<string, unknown>) => {
        cart = {
          ...cart,
          currentState: event === "checkout_reserving" ? "checkout_pending" : "awaiting_payment",
          context: { ...cart.context, ...params },
          revision: cart.revision + 1,
        };
        return cart;
      },
    );

    const capabilities = createCommerceCapabilities({
      runtime: { getInstance: async () => cart, transition },
      integrations: {
        call: vi.fn(async () => ({
          id: "cs_1",
          url: "https://checkout.test/cs_1",
        })) as never,
      },
      catalog: {
        findByType: async () => [
          {
            data: { id: "p1", price: 12.5, currency: "USD", title: "Item One" },
            status: "published",
          },
        ],
      },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
      clock: { now: () => new Date("2030-01-02T03:04:05Z") },
    });

    await capabilities["commerce.checkout"](
      { instanceId, integrationId: "stripe", metadata: { successUrl: "/success" } },
      { orgId: "org-1", requestId: "request-1", idempotencyKey: "attempt-clock" },
    );

    const snapshot = (cart.context as { checkoutSnapshot?: { capturedAt?: string } })
      .checkoutSnapshot;
    expect(snapshot?.capturedAt).toBe("2030-01-02T03:04:05.000Z");
  });
});

describe("order date agreement (VER-08 clause 2)", () => {
  const base = {
    orgId: "org-1",
    integrationId: "stripe",
    connectionId: "connection-1",
    eventType: "checkout.session.completed",
    payload: {
      client_reference_id: instanceId,
      payment_intent: "pi_1",
      payment_status: "paid",
      metadata: { aggregateInstanceId: instanceId },
    },
  };

  it("stores paidAt as strict ISO, whichever shape the provider sent", () => {
    // The filter's SQL predicate parses exactly this shape and otherwise falls back to created_at; the summary renders anything `new Date()` accepts.
    // Anything else stored here would make the shown date and the filter disagree - so the write path normalises, and this pins it.
    const mappings = createCommerceProviderEventMappings();
    const shapes = [
      "2026-12-04T10:00:00Z",
      "2026-12-04T10:00:00.123Z",
      "2026-12-04T10:00:00+00:00",
      "2026-12-04",
    ];

    for (const occurredAt of shapes) {
      const event = mappings[0]?.normalize({
        ...base,
        providerEventId: `evt-${occurredAt}`,
        occurredAt,
      });
      const paidAt = event?.params.paidAt as string | undefined;

      expect(paidAt).toBeDefined();
      // The exact form the SQL predicate accepts: seconds + millis + Z.
      expect(paidAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      // And it is the same instant, not a re-interpretation.
      expect(new Date(paidAt as string).toISOString()).toBe(paidAt);
    }
  });

  it("omits paidAt entirely when the provider sent no time, so both sides fall back together", () => {
    const mappings = createCommerceProviderEventMappings();
    const event = mappings[0]?.normalize({ ...base, providerEventId: "evt-none" });

    // Absent means the filter and the summary both use the instance's created_at - one expression, two languages.
    expect(event?.params.paidAt).toBeUndefined();
  });

  it("rejects an instant the filter cannot parse, instead of storing a date only the label can read", () => {
    // The review's counter-example: toISOString() outside years 1000-9999 emits an expanded form that the SQL predicate rejects, so storing it would put the
    // filter on created_at while the summary showed the far date. One predicate now rules both sides, and this is the case that proves it.
    const mappings = createCommerceProviderEventMappings();
    const expanded = new Date(253402300800000).toISOString();
    expect(expanded.startsWith("+")).toBe(true);

    const event = mappings[0]?.normalize({
      ...base,
      providerEventId: "evt-expanded",
      occurredAt: expanded,
    });

    expect(event?.params.paidAt).toBeUndefined();
  });
});

describe("order summary date agrees with the filter (VER-08 clause 2)", () => {
  const orderInstance = (context: Record<string, unknown>) => ({
    id: instanceId,
    stateMachine: "cart",
    currentState: "paid",
    context: { currency: "cad", items: [], paymentRef: "pi_1", checkoutAmount: 1234, ...context },
    revision: 1,
    createdAt: new Date("2026-10-02T09:00:00.000Z"),
    updatedAt: new Date("2026-10-02T09:00:00.000Z"),
  });

  const summaryFor = async (context: Record<string, unknown>) => {
    const capabilities = createCommerceCapabilities({
      runtime: {
        getInstance: async () => null,
        transition: vi.fn(),
        searchInstances: vi.fn(async () => ({
          items: [orderInstance(context)] as never,
          nextCursor: null,
        })),
      },
      integrations: { call: async <T>() => ({}) as T },
      checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    });
    const result = (await capabilities["commerce.orders.search"](
      { search: "order", limit: 10 },
      { orgId: "org-1", requestId: "query-date", idempotencyKey: "query-date" },
    )) as { items: Array<{ createdAt: string | null }> };
    return result.items[0]?.createdAt ?? null;
  };

  it("shows the canonical paidAt when the provider sent one", async () => {
    expect(await summaryFor({ paidAt: "2026-10-01T18:00:00.000Z" })).toBe(
      "2026-10-01T18:00:00.000Z",
    );
  });

  it("falls back to the recording instant when paidAt is not the shape the filter parses", async () => {
    // This is the disagreement the row is about: the SQL predicate would fall back to created_at for a date-only value, so the label must too.
    expect(await summaryFor({ paidAt: "2026-10-01" })).toBe("2026-10-02T09:00:00.000Z");
  });

  it("falls back when the provider sent no time at all", async () => {
    expect(await summaryFor({})).toBe("2026-10-02T09:00:00.000Z");
  });
});
