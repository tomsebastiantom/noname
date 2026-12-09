import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import { COMMERCE_CHECKOUT_PAID_EVENT } from "./events";
import type { FormPaymentsService } from "./payments";

/**
 * The settlement subscriber — the one place a paid form learns that the money arrived (RFC-FORM-003 §3.3).
 *
 * Two mistakes are designed out of this file because the first version made both:
 *
 * 1. **The event name was an activity type, not a domain event.** `commerce.order.paid` is registered with the
 *    audiences activity engine; `subscribe()` takes any string, so a subscriber on an event nobody publishes is
 *    silent forever. The name now lives in one exported constant
 *    (`COMMERCE_CHECKOUT_PAID_EVENT`) that the publisher and this subscriber both import — and a test asserts the
 *    constant's value, so a typo in either place fails the build instead of a customer's payment.
 * 2. **Settlement is not a flip.** The subscriber passes the provider's amount and currency through; the payments
 *    service refuses a mismatch rather than adopting it, and a replayed event is a no-op.
 *
 * Publishing the event remains commerce's job: it owns the provider webhook and the aggregate runtime. The exact diff
 * for that side is in `docs/progress/L5.md` (handoff §C), and the ledger records the dependency as PARTIAL.
 */
export function registerFormSettlementSubscriber(deps: {
  subscribe: EventSubscriber;
  payments: Pick<FormPaymentsService, "settle">;
  onError?: (error: unknown) => void;
}): void {
  const report = (error: unknown) => {
    if (deps.onError) deps.onError(error);
    else console.error("[forms] settlement failed", error);
  };

  deps.subscribe(COMMERCE_CHECKOUT_PAID_EVENT, async (rawPayload) => {
    const payload = rawPayload as {
      orgId?: string;
      checkoutId?: string;
      provider?: string;
      amountMinor?: number;
      currency?: string;
      paidAt?: string;
    };
    // Ids only, and both required: an event without them cannot name a row, and guessing would settle the wrong one.
    if (!payload.orgId || !payload.checkoutId) return;
    try {
      await deps.payments.settle({
        orgId: payload.orgId,
        checkoutId: payload.checkoutId,
        provider: payload.provider ?? "unknown",
        state: "paid",
        ...(payload.amountMinor === undefined ? {} : { amountMinor: payload.amountMinor }),
        ...(payload.currency === undefined ? {} : { currency: payload.currency }),
        ...(payload.paidAt === undefined ? {} : { paidAt: new Date(payload.paidAt) }),
      });
    } catch (error) {
      // The row stays `awaiting_payment`: a reconciliation sweep can re-read the provider, and the failure is
      // reported rather than swallowed.
      report(error);
    }
  });
}

/** Exported for the test that pins the publisher/subscriber name in one place. */
export const FORM_SETTLEMENT_EVENT = COMMERCE_CHECKOUT_PAID_EVENT;
