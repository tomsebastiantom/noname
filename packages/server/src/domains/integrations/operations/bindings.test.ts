import { COMMERCE_OPERATION_IDS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { stripeBindings } from "./stripe";
import { checkProviderBindings, fillBindingPath } from "./types";

/**
 * §J's rules for a provider's binding table (SRV-CM-12 step 2): a binding must reference a canonical operation, every canonical operation needs a binding, the path is a literal
 * and its parameters come from validated input — never from a caller-supplied string.
 */
describe("provider bindings", () => {
  it("references only canonical operations and covers the whole vocabulary", () => {
    // Rule 2 and rule 3 of the decision, in one call.
    expect(
      checkProviderBindings("stripe", stripeBindings, {
        requiredOperations: COMMERCE_OPERATION_IDS,
      }),
    ).toEqual([]);
  });

  it("rejects a binding for an id that is not canonical", () => {
    const problems = checkProviderBindings("stripe", {
      // A provider-only operation must live under a provider prefix, not in this table.
      "stripe:balance.read": { method: "GET", path: "/v1/balance" },
    } as never);
    expect(problems).toEqual(["stripe: 'stripe:balance.read' is not a canonical operation"]);
  });

  it("reports a canonical operation with no binding", () => {
    expect(checkProviderBindings("stripe", {}, { requiredOperations: ["refund.create"] })).toEqual([
      "stripe: canonical operation 'refund.create' has no binding",
    ]);
  });

  it("fills a path parameter from the input and encodes it", () => {
    const path = fillBindingPath(stripeBindings["checkout.read"]!, { sessionId: "cs/1 2" });
    expect(path).toBe("/v1/checkout/sessions/cs%2F1%202");
  });

  it("refuses to fill a parameter the input does not carry", () => {
    // The path cannot be completed from a caller's arbitrary string, because there is no such string in the input.
    expect(() => fillBindingPath(stripeBindings["checkout.read"]!, {})).toThrow(/sessionId/);
  });

  it("has no query-string parameter a caller could extend", () => {
    for (const [id, binding] of Object.entries(stripeBindings)) {
      expect(binding.path).not.toContain("?");
      // A query builder takes the validated input and returns fixed keys; nothing concatenates a caller string.
      if (binding.query) {
        const built = binding.query({ limit: 10 });
        expect(Object.keys(built).every((key) => /^[a-z_]+$/.test(key))).toBe(true);
      }
      expect(id).toMatch(/^[a-z]+\.[a-z]+$/);
    }
  });

  it("sends the order reference and the aggregate event as Stripe metadata", () => {
    const body = stripeBindings["checkout.create"]!.body!({
      amountMinor: 1999,
      currency: "CAD",
      aggregateInstanceId: "m1",
      orderRef: "o1",
    }) as string;

    expect(body).toContain("client_reference_id=m1");
    expect(body).toContain("metadata%5BaggregateEvent%5D=PAYMENT_SUCCEEDED");
    expect(body).toContain("metadata%5BorderRef%5D=o1");
  });

  it("omits the refund amount for a full refund instead of sending a zero", () => {
    const full = stripeBindings["refund.create"]!.body!({
      paymentReference: "pi_1",
      orderRef: "o1",
    }) as string;
    const partial = stripeBindings["refund.create"]!.body!({
      paymentReference: "pi_1",
      orderRef: "o1",
      amountMinor: 500,
    }) as string;

    expect(full).not.toContain("amount=");
    expect(partial).toContain("amount=500");
  });
});
