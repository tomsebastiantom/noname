import { describe, expect, it } from "vitest";
import { cartOrderStates, cartStateMachine } from "./index";

/**
 * VER-01: the order states were copied from the cart state machine into `capabilities.ts`, and the copy went stale —
 * `refund_pending` was missing, so `isOrderInstance` rejected such an order and a refund could not be confirmed.
 */
describe("cart order states", () => {
  it("names only states the state machine declares", () => {
    const declared = new Set(Object.keys(cartStateMachine.states));
    const unknown = cartOrderStates.filter((state) => !declared.has(state));

    expect(unknown).toEqual([]);
  });

  it("covers every terminal order outcome the state machine defines", () => {
    // The states an order can end in; a missing one makes a real order invisible to search and detail.
    for (const state of ["paid", "cancelled", "fulfilled", "refunded", "payment_failed"]) {
      expect(cartOrderStates).toContain(state);
    }
    // The specific regression that motivated the finding.
    expect(cartOrderStates).toContain("refund_pending");
  });

  it("does not claim a pre-order cart state", () => {
    for (const state of ["active", "checkout_pending", "awaiting_payment"]) {
      expect(cartOrderStates).not.toContain(state);
    }
  });
});
