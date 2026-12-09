import {
  createCommerceProviderEventMappings,
  createCommerceStaticContribution,
} from "@noname/verticals/commerce";
import { describe, expect, it, vi } from "vitest";
import { eventBus } from "../../kernel/runtime/event-bus";
import { processProviderEventJob } from "../integrations/provider-event-worker";
import type { ProviderForwardedEvent } from "../integrations/provider-events";
import type { FormPaymentsService } from "./payments";
import { registerFormSettlementSubscriber } from "./settlement";

/**
 * The forms settlement seam against the **real** provider-event worker and the **real** event bus.
 *
 * walk-d W9 proved the money side (a signed `checkout.session.completed` settles the row) and DEF-WD-1 proved the
 * cost of the old correlation rule: the same delivery also drove a cart transition against the submission id, failed
 * the receipt, retried, and republished `commerce.checkout.paid` four times for one payment. The fix must keep the
 * settlement and remove the wrong path, so this test wires the two halves the way `bootstrap.ts` does — the worker
 * publishes the paid announcement, the subscriber settles the submission — with no aggregate instance in the event at
 * all.
 *
 * The database is not involved: the payments service is the seam's port, and what this pins is that the page of
 * events the worker produces settles the row exactly once.
 */

const SUBMISSION_ID = "18ae8044-9040-4fdf-a4aa-0f0c5fe1437f";
const CHECKOUT_ID = "cs_test_a0J3CAOu7soKQY5T4ZzOTX0hb1ZGOxPSyN8dlmoUrT9tjSCYSHGKg0TvxZ";
const PAID_AT = "2026-12-09T07:20:21.582Z";

/** The forwarded event for a paid form session: the submission id in `client_reference_id`, no aggregate metadata. */
function paidFormCheckoutEvent(): ProviderForwardedEvent {
  return {
    orgId: "org-w9",
    integrationId: "stripe",
    connectionId: "yogastore-stripe-test",
    providerEventId: "cc5f238a-08f3-42a8-bca9-e9994ca57eb9",
    eventType: "checkout.session.completed",
    occurredAt: PAID_AT,
    payload: {
      id: CHECKOUT_ID,
      payment_status: "paid",
      amount_total: 2500,
      currency: "usd",
      client_reference_id: SUBMISSION_ID,
      metadata: {
        aggregateEvent: "PAYMENT_SUCCEEDED",
        orderRef: SUBMISSION_ID,
        source: "form",
        formId: "eef693c0-2169-4863-93e6-d4ebf1040359",
        formVersion: "1",
        submissionId: SUBMISSION_ID,
      },
    },
  };
}

describe("a paid form checkout settles from the worker's announcement", () => {
  it("settles the submission once, with no aggregate transition and no retry", async () => {
    const settle = vi.fn(async () => null);
    registerFormSettlementSubscriber({
      subscribe: eventBus.subscribe,
      payments: { settle } as unknown as FormPaymentsService,
    });

    const statuses = new Map<string, "processing" | "completed" | "failed">();
    const receipts = {
      status: async () => statuses.get("receipt") ?? null,
      claim: vi.fn(async () => "claimed" as const),
      complete: vi.fn(async () => {
        statuses.set("receipt", "completed");
      }),
      fail: vi.fn(async () => {
        statuses.set("receipt", "failed");
      }),
      deleteOlderThan: vi.fn(async () => 0),
    };
    const publish = vi.spyOn(eventBus, "publish");
    const runtime = {
      // The old defect path: a transition on the submission id can only throw, exactly as walk-d observed.
      transition: vi.fn(async () => {
        throw new Error(`AggregateInstance not found: ${SUBMISSION_ID}`);
      }),
      getInstance: vi.fn(async () => null),
      replayPersistedTransition: vi.fn(async () => false),
    };
    const deps = {
      runtime,
      mappings: createCommerceProviderEventMappings(),
      receipts,
      cart: createCommerceStaticContribution().cart,
    };

    await processProviderEventJob(paidFormCheckoutEvent(), deps);
    // A retried delivery of the same webhook: the receipt is completed, so nothing is announced again.
    await processProviderEventJob(paidFormCheckoutEvent(), deps);

    // The settlement: one `forms`-side settle, from the same signed event's own facts.
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith({
      orgId: "org-w9",
      checkoutId: CHECKOUT_ID,
      provider: "stripe",
      state: "paid",
      amountMinor: 2500,
      currency: "usd",
      paidAt: new Date(PAID_AT),
    });

    // One paid announcement for one payment, and no second copy on the retry.
    const announcements = publish.mock.calls.filter(([name]) => name === "commerce.checkout.paid");
    expect(announcements).toHaveLength(1);
    // No aggregate path was taken at all.
    expect(runtime.transition).not.toHaveBeenCalled();
    expect(receipts.fail).not.toHaveBeenCalled();
    expect(receipts.complete).toHaveBeenCalledTimes(1);

    publish.mockRestore();
  });
});
