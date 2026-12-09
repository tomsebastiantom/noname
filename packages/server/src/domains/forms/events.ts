export const FormEvents = {
  /** One row exists. Payload carries ids only — no answers, no addresses. */
  SUBMITTED: "forms.submitted",
  PUBLISHED: "forms.published",
  /** Double opt-in returned (RFC-FORM-003 §3.5): the address is now marketing-eligible. Ids only. */
  CONFIRMED: "forms.confirmed",
  /** A deliberate opt-out from a form link (§3.5): the withdrawal and, for `scope:'all'`, the suppression. */
  OPTED_OUT: "forms.opted_out",
  /** A form payment was settled by the provider's verified event (§3.3). Emitted by no browser. */
  PAYMENT_SETTLED: "forms.payment_settled",
} as const;

/**
 * The commerce event a form waits for, **owned by the publisher**.
 *
 * This constant exists because the first version subscribed to `commerce.order.paid` — an **audiences activity
 * type**, not a domain event. `subscribe()` accepts any string, so the subscriber was simply never called: a paid
 * form would have stayed `awaiting_payment` forever, with no error anywhere.
 *
 * Commerce must emit this name after its provider-event aggregate runtime accepts the payment (one event-bus call with
 * `{orgId, checkoutId, provider, amountMinor, currency, paidAt}`).
 * Both sides import this constant, and `settlement.test.ts` pins the value, so a rename on one side fails a test
 * instead of a customer's payment.
 *
 * Deliberately **not** a member of `FormEvents`: that object is the list of events *this* domain publishes, and
 * analytics auto-subscribes to every name in it.
 */
export const COMMERCE_CHECKOUT_PAID_EVENT = "commerce.checkout.paid";
