import { describe, expect, it } from "vitest";
import {
  COMMERCE_OPERATION_IDS,
  checkoutCreateInputSchema,
  commerceOperations,
  operationSchema,
  refundCreateInputSchema,
} from "./integration-operations";

/**
 * SRV-CM-12's vocabulary rules (PLAN-DECIDED-WORK §J): canonical ids are namespaced, every input is bounded here rather than in a binding, and an id outside the set has no
 * schema — which is what lets `integrations.call` reject an unknown operation as a coded error instead of proxying something arbitrary.
 */
describe("canonical integration operations", () => {
  it("namespaces every canonical id and keeps provider-only work out of the set", () => {
    for (const id of COMMERCE_OPERATION_IDS) {
      // `checkout.create` — never `stripe.checkout.create`: a canonical operation is what the caller wants, not who provides it.
      expect(id).toMatch(/^[a-z]+\.[a-z]+$/);
      expect(id).not.toMatch(/^(stripe|paypal|slack):/);
    }
  });

  it("bounds money in the operation rather than in a binding", () => {
    const valid = { amountMinor: 1999, currency: "CAD", aggregateInstanceId: "m1", orderRef: "o1" };
    expect(checkoutCreateInputSchema.safeParse(valid).success).toBe(true);

    // A float amount is the classic provider bug; minor units are integers or the input is wrong.
    expect(checkoutCreateInputSchema.safeParse({ ...valid, amountMinor: 19.99 }).success).toBe(
      false,
    );
    expect(checkoutCreateInputSchema.safeParse({ ...valid, amountMinor: -1 }).success).toBe(false);
    // Currency is ISO-4217, not a symbol.
    expect(checkoutCreateInputSchema.safeParse({ ...valid, currency: "$" }).success).toBe(false);
  });

  it("treats an omitted refund amount as a full refund, not as zero", () => {
    const base = { paymentReference: "pi_1", orderRef: "o1" };
    expect(refundCreateInputSchema.safeParse(base).success).toBe(true);
    // Zero is not a legal partial refund: it would silently refund nothing.
    expect(refundCreateInputSchema.safeParse({ ...base, amountMinor: 0 }).success).toBe(false);
  });

  it("has no schema for an id outside the set", () => {
    expect(operationSchema("checkout.create")).toBeDefined();
    expect(operationSchema("/v1/customers?limit=10000")).toBeUndefined();
    expect(operationSchema("stripe:balance.read")).toBeUndefined();
  });

  it("gives every operation a summary, so the set is readable without the code", () => {
    for (const id of COMMERCE_OPERATION_IDS) {
      expect(commerceOperations[id].summary.length).toBeGreaterThan(10);
    }
  });
});
