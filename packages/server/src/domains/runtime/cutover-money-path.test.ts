import { PERMISSIONS } from "@noname/auth";
import {
  createCommerceCapabilities,
  createCommerceProviderEventMappings,
  createStripeCheckoutAdapter,
  createStripeRefundAdapter,
} from "@noname/verticals/commerce";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../kernel/errors/error-handler";
import { registerCapabilityRoutes } from "../capabilities/http/routes";
import type { CapabilityIdempotencyStore, IdempotencyClaim } from "../capabilities/idempotency";
import { capabilityEntries, createCapabilityRegistry } from "../capabilities/registry";
import { processProviderEventJob } from "../integrations/provider-event-worker";
import type { ProviderForwardedEvent } from "../integrations/provider-events";
import { createCutoverTestStack } from "./cutover-test-stack";
import type { StateMachineRuntimeHooks } from "./engine";

/**
 * **The money path, over the real HTTP routes, with the production wiring** — the cutover's acceptance test
 * (RFC-WORKFLOW-006 §7 step 5, L31).
 *
 * The question this file answers is the one a unit test of the computer cannot: *does commerce still get paid and refunded
 * when every transition is computed by a published workflow document?* So nothing here mocks the stateMachine path. The domain is
 * `createRuntimeDomain` exactly as `bootstrap.ts` builds it (`createCutoverTestStack`: the instance store, the published
 * documents, the pinned resolver and `createDocumentTransitionComputer`), the routes are `createRuntimeRoutes` and
 * `registerCapabilityRoutes` as the server mounts them, and the payment arrives through
 * `processProviderEventJob` — the function the provider-event worker calls.
 *
 * ### Why the steps do not all arrive on `/api/runtime/:id/:event`
 *
 * A cart's events reach the stateMachine through **three** HTTP surfaces in production, by design, and this walk uses all three
 * rather than pretending otherwise:
 *
 * | Step | Surface | Why not the stateMachine route |
 * |---|---|---|
 * | `start`, `addToCart` | `POST /api/runtime/cart/start`, `POST /api/runtime/cart/:id/addToCart` | — |
 * | `checkout_reserving`, `checkout_started` | `POST /api/capabilities/commerce.checkout` | server-driven: a browser may not reserve or start a checkout |
 * | `PAYMENT_SUCCEEDED` | provider event → `processProviderEventJob` | the cart routes refuse provider events (asserted here: 403), so a spoofed amount cannot mark a cart paid |
 * | `REFUND_ORDER`, `REFUND_CONFIRMED` | `POST /api/capabilities/commerce.orders.refund` | an order operation with an actor and a provider call, not a cart event |
 *
 * Only the two row stores are in memory, and the payment provider is a double — the two places production is external.
 */

vi.mock("../../kernel/auth/http/deny-unless", () => ({ denyUnless: async () => null }));

const ORG = "org-money-path";
const USER = "user-money-path";
/** The catalog price the checkout snapshot is built from: 9.99 USD → 999 minor units. */
const PRICE_MINOR = 999;

function fakeIdempotency(): CapabilityIdempotencyStore {
  const completed = new Map<string, unknown>();
  return {
    async claim(orgId, capability, key): Promise<IdempotencyClaim> {
      const id = `${orgId}:${capability}:${key}`;
      return completed.has(id)
        ? { kind: "replay", result: completed.get(id) }
        : { kind: "claimed", claimToken: id };
    },
    async complete(orgId, capability, key, _claimToken, result) {
      completed.set(`${orgId}:${capability}:${key}`, result);
    },
    async fail() {
      // A failed attempt releases the key: this walk never retries a failed command, so nothing to do.
    },
  };
}

async function createMoneyPathApp(options: { publish?: boolean } = {}) {
  const transitions: Array<{ event: string; fromState: string; toState: string }> = [];
  const hooks: StateMachineRuntimeHooks = {
    async onTransitionComplete(transition) {
      transitions.push({
        event: transition.event,
        fromState: transition.fromState,
        toState: transition.toState,
      });
    },
  };
  const stack = await createCutoverTestStack({
    orgId: ORG,
    definitions: [cartStateMachine],
    hooks,
    ...(options.publish === false ? { publish: false } : {}),
  });

  // The commerce capabilities, composed exactly as `createCommerceContribution` composes them, with the two external edges
  // doubled: the catalog (a product at 9.99 USD) and the provider (`integrations.call`).
  const commerce = createCommerceCapabilities({
    runtime: stack.engine,
    integrations: {
      call: async (_orgId: string, operation: string) =>
        operation === "refund.create"
          ? { id: "re_money_1", status: "succeeded" }
          : { id: "cs_money_1", url: "https://checkout.test/cs_money_1" },
    } as never,
    catalog: {
      findByType: async () => [
        { data: { id: "p1", price: 9.99, currency: "USD", title: "Widget" }, status: "published" },
      ],
    } as never,
    checkoutProviders: { stripe: createStripeCheckoutAdapter() },
    refundProviders: { stripe: createStripeRefundAdapter() },
  });

  const app = new Hono();
  app.onError(
    (error, c) =>
      handleDomainError(error, c) ??
      c.json({ error: error instanceof Error ? error.message : "failed" }, 500),
  );
  app.use("*", async (c, next) => {
    c.set("orgId", ORG);
    c.set("userId", USER);
    await next();
  });
  app.route("/api/runtime", stack.domain.routes);
  const capabilityRoutes = new Hono();
  registerCapabilityRoutes(
    capabilityRoutes,
    createCapabilityRegistry(
      capabilityEntries({
        "commerce.checkout": {
          handler: commerce["commerce.checkout"],
          kind: "command" as const,
          permission: PERMISSIONS.STOREFRONT_VIEW,
          extension: "commerce",
        },
        "commerce.orders.refund": {
          handler: commerce["commerce.orders.refund"],
          kind: "command" as const,
          permission: PERMISSIONS.STOREFRONT_VIEW,
          extension: "commerce",
        },
      }),
    ),
    { get: async () => ({ publishableKey: "store-key" }) } as never,
    fakeIdempotency(),
    { membership: async () => true, isExtensionInstalled: async () => true },
  );
  app.route("/api/capabilities", capabilityRoutes);

  return { app, stack, transitions };
}

type Reply<T> = { status: number; body: T };

async function send<T = Record<string, unknown>>(
  app: Hono,
  path: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<Reply<T>> {
  const response = await app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) as T };
  } catch {
    throw new Error(`non-JSON response from ${path} (${response.status}): ${text.slice(0, 300)}`);
  }
}

/** The provider's own announcement for a paid checkout — the payload the mapping normalizes into `PAYMENT_SUCCEEDED`. */
function paidCheckoutEvent(instanceId: string, amountTotal = PRICE_MINOR): ProviderForwardedEvent {
  return {
    orgId: ORG,
    integrationId: "stripe",
    connectionId: "connection-money",
    providerEventId: `evt-${instanceId}-${amountTotal}`,
    eventType: "checkout.session.completed",
    payload: {
      client_reference_id: instanceId,
      payment_intent: `pi_${instanceId}`,
      payment_status: "paid",
      amount_total: amountTotal,
      currency: "usd",
      // The checkout capability names the cart through this metadata; `client_reference_id` is only the provider's
      // own reference and is never read as a state machine id (walk-d DEF-WD-1).
      metadata: { aggregateInstanceId: instanceId },
    },
  } as ProviderForwardedEvent;
}

async function startAndCheckout(app: Hono): Promise<string> {
  const start = await send<{ data: { id: string; currentState: string; revision: number } }>(
    app,
    "/api/runtime/cart/start",
    { context: { items: [] } },
  );
  expect(start.status).toBe(201);
  expect(start.body.data.currentState).toBe("active");
  const id = start.body.data.id;

  const added = await send<{ data: { currentState: string; revision: number } }>(
    app,
    `/api/runtime/cart/${id}/addToCart`,
    { expectedRevision: 1, items: [{ productId: "p1", quantity: 1 }] },
  );
  expect(added.status).toBe(200);
  expect(added.body.data.currentState).toBe("active");

  const checkout = await send<{ data: { redirectUrl: string } }>(
    app,
    "/api/capabilities/commerce.checkout",
    { input: { instanceId: id, integrationId: "stripe" } },
    { "Idempotency-Key": `checkout-${id}` },
  );
  expect(checkout.status).toBe(200);
  return id;
}

describe("the money path over the real HTTP routes, on the document computer", () => {
  let test: Awaited<ReturnType<typeof createMoneyPathApp>>;

  beforeEach(async () => {
    test = await createMoneyPathApp();
  });

  it("walks active → awaiting_payment → paid → refunded and fires the projection hook", async () => {
    const id = await startAndCheckout(test.app);

    // --- the checkout capability moved the cart through two documents -------------------------------
    const awaitingPayment = await test.stack.engine.getInstance(ORG, id);
    expect(awaitingPayment?.currentState).toBe("awaiting_payment");
    expect(awaitingPayment?.context.checkoutSnapshot).toMatchObject({
      currency: "USD",
      totalMinor: PRICE_MINOR,
    });

    // --- PAYMENT_SUCCEEDED: the guarded transition (the P0) passes on the production path ------------
    await processProviderEventJob(paidCheckoutEvent(id), {
      runtime: test.stack.engine,
      cart: { stateMachine: "cart", paidState: "paid" },
      mappings: createCommerceProviderEventMappings(),
    });
    const paid = await test.stack.engine.getInstance(ORG, id);
    expect(paid?.currentState).toBe("paid");
    expect(paid?.context.paymentRef).toBe(`pi_${id}`);
    // The post-commit projection hook ran for the paid transition — the order/audience/analytics/notification pipeline.
    expect(test.transitions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "PAYMENT_SUCCEEDED", toState: "paid" }),
      ]),
    );

    // --- the refund command walks paid → refund_pending → refunded over its own HTTP route -----------
    const refund = await send<{ data: { id: string; status: string } }>(
      test.app,
      "/api/capabilities/commerce.orders.refund",
      { input: { orderId: id, expectedRevision: paid?.revision } },
      { "Idempotency-Key": `refund-${id}` },
    );
    expect(refund.status).toBe(200);
    expect(refund.body.data.status).toBe("refunded");
    expect((await test.stack.engine.getInstance(ORG, id))?.currentState).toBe("refunded");
  });

  it("refuses the guarded PAYMENT_SUCCEEDED when the provider amount does not match, naming the state", async () => {
    const id = await startAndCheckout(test.app);

    // A provider announcement for a *different* amount: the document's payment condition refuses it.
    await expect(
      processProviderEventJob(paidCheckoutEvent(id, PRICE_MINOR + 1), {
        runtime: test.stack.engine,
        cart: { stateMachine: "cart", paidState: "paid" },
        mappings: createCommerceProviderEventMappings(),
      }),
    ).rejects.toThrow(`Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment`);

    const unchanged = await test.stack.engine.getInstance(ORG, id);
    expect(unchanged?.currentState).toBe("awaiting_payment");
    expect(unchanged?.context.paymentRef).toBeUndefined();
    // The refusal is in the transition log — a rejection is a legal answer and is recorded, not dropped.
    const rejected = (await test.stack.storage.listTransitions(id)).filter(
      (record) => record.event === "PAYMENT_SUCCEEDED" && !record.success,
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.error).toBe(
      "Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment",
    );
  });

  it("refuses an invalid transition over the HTTP endpoint with the stateMachine type's own reason", async () => {
    const id = await startAndCheckout(test.app);
    const before = await test.stack.engine.getInstance(ORG, id);

    // `addToCart` is not declared in `awaiting_payment`: the document's rejection step refuses it and the engine answers 400
    // with the sentence the old computer produced word for word (RFC-006 §D3).
    const refused = await send<{ error: string; code: string }>(
      test.app,
      `/api/runtime/cart/${id}/addToCart`,
      { expectedRevision: before?.revision, items: [{ productId: "p1", quantity: 1 }] },
    );
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("VALIDATION_ERROR");
    expect(refused.body.error).toContain("Event addToCart was rejected in state awaiting_payment");

    const unchanged = await test.stack.engine.getInstance(ORG, id);
    expect(unchanged?.revision).toBe(before?.revision);
    expect(unchanged?.currentState).toBe("awaiting_payment");
  });

  it("keeps provider payment events off the client route (the boundary that makes the provider path authoritative)", async () => {
    const id = await startAndCheckout(test.app);
    const spoof = await send(test.app, `/api/runtime/cart/${id}/PAYMENT_SUCCEEDED`, {
      amount: PRICE_MINOR,
      currency: "USD",
    });
    // A browser cannot mark a cart paid: the amount it posts is not evidence of money.
    expect(spoof.status).toBe(403);
    expect((await test.stack.engine.getInstance(ORG, id))?.currentState).toBe("awaiting_payment");
  });

  it("treats a no-op self-transition as a success — the recorded API change from the cutover", async () => {
    // **RFC-006 §2.2 #10, now a caller-visible change** (L31 round 2, P1-6). The XState engine answered a self-edge with no
    // context change as a *rejection* (400 "Event addToCart was rejected in state active"); the document takes the edge, so
    // the same request is a 200 that commits a revision. It is recorded, not hidden: a client that relied on the 400 sees a
    // success, and the projection hook runs. Both shapes are asserted so the change cannot drift silently in either
    // direction.
    const start = await send<{ data: { id: string; revision: number } }>(
      test.app,
      "/api/runtime/cart/start",
      { context: { items: [] } },
    );
    expect(start.status).toBe(201);
    const id = start.body.data.id;

    const first = await send<{ data: { revision: number } }>(
      test.app,
      `/api/runtime/cart/${id}/addToCart`,
      { expectedRevision: 1, items: [{ productId: "p1", quantity: 1 }] },
    );
    expect(first.status).toBe(200);

    // The identical mutation again: same params, so the merged context does not change — the case that used to be refused.
    const second = await send<{ data: { revision: number } }>(
      test.app,
      `/api/runtime/cart/${id}/addToCart`,
      {
        expectedRevision: first.body.data.revision,
        items: [{ productId: "p1", quantity: 1 }],
      },
    );
    expect(second.status).toBe(200);
    expect(second.body.data.revision).toBe(first.body.data.revision + 1);
    // …and `clear` is the other instance of the same rule: it sends no params, so the merged context is unchanged. The cart in
    // this case does hold `p1` — the point is the *no context change*, not an empty cart.
    const cleared = await send(test.app, `/api/runtime/cart/${id}/clear`, {
      expectedRevision: second.body.data.revision,
    });
    expect(cleared.status).toBe(200);

    // Each attempt is a run: two `addToCart` mutations and one `clear` wrote three.
    const runs = await test.stack.workflowStore.listRuns(ORG, { limit: 20, offset: 0 });
    expect(runs.total).toBe(3);
  });

  it("refuses a start with the operator action when no version is published", async () => {
    const unpublished = await createMoneyPathApp({ publish: false });
    // The start pin refuses before an instance exists (review P1-4): a fresh tenant with no published documents gets a named
    // 400 that names the operator action, not a cart id whose every event would fail.
    const start = await send<{ error: string; code: string }>(
      unpublished.app,
      "/api/runtime/cart/start",
      { context: {} },
    );
    expect(start.status).toBe(400);
    expect(start.body.error).toContain("no published compiled document set");
    expect(start.body.error).toContain("publish the state machine version");
  });
});
