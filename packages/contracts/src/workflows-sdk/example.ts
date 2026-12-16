import { SDK_LIMITS, SDK_STEP_TRAITS } from "./generated";
import type { WorkflowClient } from "./index";

/**
 * A worked example of the external workflow API, executable and typechecked (A3 §2: "a generated module/package
 * plus a usage sample").
 *
 * The scenario is the one the RFC uses: an integration starts `order-thanks` for one buyer, polls the timeline,
 * delivers `payment.succeeded` into its `await`, and reads the outcome. Every call goes through the **generated**
 * client, so the paths, the body shapes and the response types are the contract's.
 *
 * What a caller must supply:
 *
 * - a **scoped workflow token** for `order-thanks` (minted once with a human session —
 *   `POST /api/workflows/tokens { workflowId: "<the workflow's UUID>" }`; the token is returned by that call and by nothing
 *   else);
 * - the API origin.
 *
 * ```ts
 * const client = createWorkflowClient({
 *   baseUrl: "https://acme.example",
 *   credential: { kind: "token", token: process.env.WORKFLOW_TOKEN! },
 * });
 * const result = await runOrderThanksIntegration(client);
 * ```
 */

/**
 * A document that uses only vocabulary the manifest publishes, with the bounds taken from it rather than restated:
 *
 * - the first step is a `wait`, and the manifest says `wait` is blocking — so the run **must** use the durable driver
 *   (an inline run refuses to park). The driver is derived from that trait instead of being typed here, so a change to
 *   the vocabulary changes the sample;
 * - the `await` timeout is bounded by `SDK_LIMITS.maxWaitDays`, because a document the manifest's own limits refuse is
 *   not a usable sample.
 */
export function buildOrderThanksDocument(customer: string): {
  driver: "durable" | "inline";
  document: unknown;
} {
  const parksOnTheFirstStep = SDK_STEP_TRAITS.wait.blocking;
  const timeoutDays = Math.min(5, SDK_LIMITS.maxWaitDays);

  return {
    driver: parksOnTheFirstStep ? "durable" : "inline",
    document: {
      name: "order-thanks",
      trigger: { event: "order.paid" },
      steps: [
        // 2 days later, ask for a review; then park on the payment webhook for up to five days.
        { id: "pause", kind: "wait" as const, params: { days: 2 } },
        {
          id: "ask",
          kind: "send" as const,
          params: { trigger: "review.request", channel: "email" },
        },
        {
          id: "paid",
          kind: "await" as const,
          params: {
            event: "payment.succeeded",
            timeout: { days: timeoutDays },
            correlationKey: "input.customer",
          },
        },
        { id: "done", kind: "end" as const, params: { reason: `thanks sent to ${customer}` } },
      ],
    },
  };
}

/** The workflow the sample runs: its immutable id (the one identity a start names), not its display label. */
export const ORDER_THANKS_WORKFLOW_ID = "00000000-0000-4000-8000-000000000001";

/** The audience of the sample: the buyer whose payment the run is waiting for. */
export interface OrderThanksAudience {
  customer: string;
}

/**
 * Start → poll the timeline → deliver the event → read the outcome.
 *
 * The poll after the delivery is not decoration: `POST /events` answers **202 accepted** (the worker resolves the
 * waiting run), so the caller's next fact is a timeline read, not a delivery count.
 */
export async function runOrderThanksIntegration(
  client: WorkflowClient,
  audience: OrderThanksAudience = { customer: "sam@example.com" },
): Promise<{ runId: string; finalStatus: string; steps: string[] }> {
  const { driver } = buildOrderThanksDocument(audience.customer);
  // Identity is the workflow's immutable UUID; the display label "order-thanks" is never an identity or a lookup key.
  const started = await client.startRun({
    body: {
      workflowId: ORDER_THANKS_WORKFLOW_ID,
      input: { customer: audience.customer, to: audience.customer },
      driver,
    },
  });

  const firstTimeline = await client.runEvents({
    params: { id: started.run.id },
    query: { afterSeq: 0 },
  });
  const cursor = firstTimeline.events.at(-1)?.seq ?? 0;

  // The event the run is parked on. A token scoped to `order-thanks` may only resolve *this* workflow's waits.
  await client.deliverEvent({
    body: { event: "payment.succeeded", correlationKey: audience.customer },
  });

  const after = await client.run({ params: { id: started.run.id } });
  const remainder = await client.runEvents({
    params: { id: started.run.id },
    query: { afterSeq: cursor },
  });

  return {
    runId: after.run.id,
    finalStatus: after.run.status,
    steps: remainder.events.flatMap((event) => (event.stepId ? [event.stepId] : [])),
  };
}
