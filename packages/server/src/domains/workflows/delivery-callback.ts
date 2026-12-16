import type { EventSubscriber } from "../../kernel/runtime/event-bus";
import { CommsEvents } from "../notifications/events";
import type { WorkflowAdvanceJob } from "./event-queue";

/**
 * A delivery callback resolves an `await` (COMMS-005 §3, §5.2).
 *
 * `message/notify.ts` hands the message to the delivery worker; the provider then calls back with `delivered`, `bounced`
 * or `failed`. That callback is the external fact a workflow may be waiting on — `await { event: "comms.delivery.delivered",
 * correlationKey: "facts.<sendStep>.deliveryId" }` — and until it reached `deliverEvent` the only way to resolve such a
 * wait was the server-to-server `POST /api/workflows/events` route.
 *
 * **Why a subscriber and not an import.** The arrow in RFC-REPORTS-001 §4 is `workflows → reports`; the same shape applies
 * to comms: notifications announces the outcome on the event bus it already uses for outbound webhooks, and this module
 * (owned by the workflow domain) translates it. `bootstrap.ts` joins them with `subscribe: eventBus.subscribe`, exactly as
 * it joins the export handler. Notifications never learns that workflows exist.
 *
 * **Why the topic constant is imported from comms** (rather than re-spelled here): the event name is comms' published
 * contract, like the `comms.sent` names the outbound router subscribes to. A second literal would be a second source for
 * one string; the dependency is a constant in one 20-line module, not the comms domain, and the arrow stays
 * `workflows → notifications`.
 *
 * **Why it enqueues instead of advancing inline.** The same reason `POST /api/workflows/events` answers 202 (SRV-EX-12):
 * an advance can run several steps and call effects, and a provider webhook must not hold a request for that. The job id is
 * derived from the event identity, so a provider retry of the same callback does not deliver it twice; the run itself has
 * left the wait once resolved, which makes a duplicate delivery a no-op.
 */
export interface WorkflowDeliveryCallbackDeps {
  subscribe: EventSubscriber;
  /** The event worker's queue producer; injected so the translation is testable without BullMQ. */
  enqueue: (job: WorkflowAdvanceJob) => Promise<void>;
}

/** The normalized delivery outcomes a wait can name; `comms.delivery.<outcome>`. */
export const WORKFLOW_DELIVERY_EVENT_PREFIX = "comms.delivery.";

interface DeliveryOutcome {
  orgId?: unknown;
  deliveryId?: unknown;
  event?: unknown;
  provider?: unknown;
  occurredAt?: unknown;
}

export function startWorkflowDeliveryCallback(deps: WorkflowDeliveryCallbackDeps): void {
  deps.subscribe(CommsEvents.DELIVERY_OUTCOME, async (raw) => {
    const payload = (raw ?? {}) as DeliveryOutcome;
    // A malformed payload is not a workflow's problem; the shape is checked once, here, and the bus subscriber failure
    // counter is not the right place for "someone published rubbish".
    if (
      typeof payload.orgId !== "string" ||
      typeof payload.deliveryId !== "string" ||
      typeof payload.event !== "string"
    ) {
      return;
    }
    await deps.enqueue({
      orgId: payload.orgId,
      event: `${WORKFLOW_DELIVERY_EVENT_PREFIX}${payload.event}`,
      payload,
      // The delivery id is the correlation key: a run awaiting *this* delivery is resolved, and an unkeyed wait is not
      // resolved by another customer's callback (the same rule as every other awaited event, RFC-004 D14).
      correlationKey: payload.deliveryId,
      // A provider callback carries no workflow scope: it is the platform's own event, delivered tenant-wide.
      workflowId: null,
    });
  });
}
