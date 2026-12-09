import type { ProviderBindings } from "./types";

/**
 * Stripe's bindings for the canonical operations (SRV-CM-12, §J step 2).
 *
 * Transcribed from the commerce adapters that call Stripe today — the form encoding is the same one `encodeStripeCheckoutForm` produced, moved here so the provider's shape exists in
 * exactly one place. Nothing in this file is reachable by a caller: an operation id selects the binding, and the binding decides the path.
 */
export const stripeBindings: ProviderBindings = {
  "checkout.create": {
    method: "POST",
    path: "/v1/checkout/sessions",
    headers: (input): Record<string, string> => {
      const key = input.idempotencyKey;
      return typeof key === "string" && key ? { "Idempotency-Key": key } : {};
    },
    body: (input) => {
      // Stripe wants form encoding for this endpoint, not JSON.
      const values = new URLSearchParams({
        mode: "payment",
        success_url: typeof input.successUrl === "string" ? input.successUrl : "",
        cancel_url: typeof input.cancelUrl === "string" ? input.cancelUrl : "",
        client_reference_id: String(input.aggregateInstanceId ?? ""),
      });
      values.set("line_items[0][price_data][currency]", String(input.currency ?? ""));
      values.set("line_items[0][price_data][unit_amount]", String(input.amountMinor ?? 0));
      values.set("line_items[0][price_data][product_data][name]", "Order payment");
      values.set("line_items[0][quantity]", "1");
      values.set("metadata[aggregateEvent]", "PAYMENT_SUCCEEDED");
      values.set("metadata[orderRef]", String(input.orderRef ?? ""));
      for (const [key, value] of Object.entries(
        (input.metadata as Record<string, string> | undefined) ?? {},
      )) {
        values.set(`metadata[${key}]`, value);
      }
      return values.toString();
    },
  },

  "checkout.read": {
    method: "GET",
    path: "/v1/checkout/sessions/:sessionId",
  },

  "refund.create": {
    method: "POST",
    path: "/v1/refunds",
    headers: (input): Record<string, string> => {
      const key = input.idempotencyKey;
      return typeof key === "string" && key ? { "Idempotency-Key": key } : {};
    },
    body: (input) => {
      // An omitted amount is a full refund: Stripe treats a missing `amount` that way, and the schema refuses a `0` rather than sending one.
      const values = new URLSearchParams({
        payment_intent: String(input.paymentReference ?? ""),
        metadata: String(input.orderRef ?? ""),
      });
      if (typeof input.amountMinor === "number") values.set("amount", String(input.amountMinor));
      if (typeof input.reason === "string" && input.reason) values.set("reason", input.reason);
      return values.toString();
    },
  },
};
