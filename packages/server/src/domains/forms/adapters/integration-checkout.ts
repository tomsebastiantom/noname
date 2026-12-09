import type { IntegrationOperationCaller } from "@noname/contracts";
import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import type { CheckoutSession, CheckoutSessionInput, FormCheckoutPort } from "../payments";

/**
 * `FormCheckoutPort` over the integration layer's `checkout.create` operation — the same binding commerce's Stripe
 * adapter calls (`domains/integrations/operations/stripe.ts`), so there is still **one** provider path and no
 * second payments integration (RFC-FORM-003 §10: "a second payments provider path" is a non-goal).
 *
 * Why not `commerce.checkout` itself: that capability takes a **cart aggregate instance** (`cart` aggregate runtime,
 * guest-cart ownership, `checkout_pending` reservation) and has no way to create a session for a form submission's
 * amount without one. The RFC anticipated exactly this as falsifier 2 ("if `commerce.checkout` cannot be created
 * server-side for a known amount without a cart, E2 needs a commerce change"). The operation binding has no such
 * requirement: it takes the amount, the currency, the metadata and the idempotency key, which is the whole request
 * a hosted checkout session needs.
 *
 * What this adapter deliberately does **not** own: the webhook, the refund path and the provider's aggregate runtime.
 * Commerce keeps those, and the settlement event is the seam (see `settlement.ts`).
 */

export interface FormCheckoutAdapterOptions {
  /** `integrations.call` from the composition root. */
  call: IntegrationOperationCaller;
  /** Provider name recorded on the row and in the handoff (default `stripe`). */
  provider?: string;
  /** Does this tenant have the checkout integration connected? Drives the publish gate. */
  hasCheckoutIntegration: (orgId: string) => Promise<boolean>;
  /** Where the visitor lands after paying. Defaults to the form's success redirect when absent. */
  origin?: () => string;
}

const checkoutSessionResult = {
  parse(raw: unknown): { id: string; url: string } {
    if (typeof raw !== "object" || raw === null) {
      throw new ServiceUnavailableError("the checkout provider returned no session");
    }
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== "string" || typeof record.url !== "string") {
      throw new ServiceUnavailableError("the checkout provider returned an invalid session");
    }
    return { id: record.id, url: record.url };
  },
};

export function createIntegrationFormCheckout(
  options: FormCheckoutAdapterOptions,
): FormCheckoutPort {
  const provider = (options.provider ?? "stripe").toLowerCase();

  return {
    async available(orgId) {
      try {
        return await options.hasCheckoutIntegration(orgId);
      } catch (cause) {
        // A lookup failure must not publish a paid form that cannot take money.
        noteSwallowed("forms.checkout.available", cause);
        return false;
      }
    },

    async createSession(input: CheckoutSessionInput): Promise<CheckoutSession> {
      const origin = options.origin?.().replace(/\/$/, "");
      const raw = await options.call(input.orgId, "checkout.create", {
        amountMinor: input.amountMinor,
        currency: input.currency,
        // The provider's own reference for this session (`client_reference_id` in its request): the submission id, which
        // is what a human reconciling the session in the provider's dashboard needs. It is deliberately **not** an
        // aggregate instance — a submission is not a cart, and no provider mapping may infer an aggregate instance from
        // this field. The session's `metadata` below is what names the row for the settlement subscriber.
        aggregateInstanceId: input.submissionId,
        orderRef: input.submissionId,
        successUrl: input.successUrl ?? (origin ? `${origin}/f/${input.formId}/paid` : undefined),
        cancelUrl: input.cancelUrl ?? (origin ? `${origin}/f/${input.formId}` : undefined),
        // The metadata is how a human (and the settlement subscriber) reconciles a provider session to a row.
        metadata: {
          source: "form",
          formId: input.formId,
          formVersion: String(input.formVersion),
          submissionId: input.submissionId,
        },
        idempotencyKey: input.idempotencyKey,
      });
      const parsed = checkoutSessionResult.parse(raw);
      return { provider, checkoutId: parsed.id, redirectUrl: parsed.url };
    },
  };
}
