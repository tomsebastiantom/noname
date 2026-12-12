import { describe, expect, it, vi } from "vitest";
import { cartOrderStates } from "./aggregate-types";
import { createCommerceCapabilities } from "./capabilities";

/**
 * `VER-09` (with `VER-01`): the read capabilities must see every state the state machine calls a placed order.
 *
 * The flow test proves the doubles; this proves the contract. `orders.search` used to default to a hand-written
 * `["paid", "cancelled", "fulfilled"]`, so a `refund_pending` or `refunded` order existed for `orders.get` but was invisible to the list an
 * operator actually uses. The states come from `cartOrderStates`, so a state added without a visibility decision fails here.
 */
const CTX = { orgId: "org-1", requestId: "req-1", idempotencyKey: "idem-1" };

const ORDER_ID = "11111111-1111-4111-8111-111111111111";

const ORDER_CONTEXT = {
  orderRef: "order:1",
  currency: "cad",
  amountMinor: 1000,
  checkoutAmount: 1000,
  checkoutCurrency: "cad",
};

type SearchQuery = { states?: string[] };

function capabilitiesFor(state: string) {
  const searchSpy = vi.fn(async (_orgId: string, _query: SearchQuery) => ({
    items: [],
    nextCursor: null,
  }));
  const instance = {
    id: ORDER_ID,
    stateMachine: "cart",
    currentState: state,
    context: ORDER_CONTEXT,
    revision: 1,
    createdAt: new Date("2026-10-01T12:00:00Z"),
    updatedAt: new Date("2026-10-01T12:00:00Z"),
  };
  const capabilities = createCommerceCapabilities({
    runtime: { getInstance: async () => instance, searchInstances: searchSpy },
    integrations: { call: (async () => ({})) as never },
    catalog: { findByType: async () => [] },
  } as never);
  return { capabilities, searchSpy };
}

function statesOf(
  searchSpy: ReturnType<typeof capabilitiesFor>["searchSpy"],
): string[] | undefined {
  return searchSpy.mock.calls[0]?.[1]?.states;
}

describe("order state visibility (state machine contract)", () => {
  it("finds every order state in search", async () => {
    for (const state of cartOrderStates) {
      const { capabilities, searchSpy } = capabilitiesFor(state);

      await capabilities["commerce.orders.search"]({}, CTX);

      expect(statesOf(searchSpy)).toContain(state);
    }
  });

  it("returns every order state from detail", async () => {
    for (const state of cartOrderStates) {
      const { capabilities } = capabilitiesFor(state);

      await expect(
        capabilities["commerce.orders.get"]({ orderId: ORDER_ID }, CTX),
      ).resolves.toMatchObject({ orderRef: "order:1" });
    }
  });

  it("still honours an explicit status filter", async () => {
    const { capabilities, searchSpy } = capabilitiesFor("paid");

    await capabilities["commerce.orders.search"]({ status: "refunded" }, CTX);

    expect(statesOf(searchSpy)).toEqual(["refunded"]);
  });
});
