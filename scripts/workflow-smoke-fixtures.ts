import type { WorkflowDocument } from "../packages/server/src/domains/workflows/document";

export type WorkflowDraft = WorkflowDocument;

/** send -> switch on the delivery fact -> end. */
export const linearFeature: WorkflowDraft = {
  name: "smoke-linear",
  description: "send -> switch on the delivery fact -> end",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "send", send: { trigger: "review.request" } },
    {
      id: "branch",
      switch: [
        { when: { "send.deliveryId": { exists: true } }, goto: "done" },
        { goto: "end" },
      ],
    },
    { id: "done", end: { reason: "delivered" } },
  ],
};

/** Two sends with a one-second wait between them — the restart-survival case. */
export const durableFeature: WorkflowDraft = {
  name: "smoke-durable",
  description: "send -> wait one second -> send",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "first", send: { trigger: "smoke.first" } },
    { id: "pause", wait: { seconds: 1 } },
    { id: "second", send: { trigger: "smoke.second" } },
  ],
};

/** Parks on an event; the event is what finishes it. */
export const awaitEventFeature: WorkflowDraft = {
  name: "smoke-await-event",
  description: "await payment.succeeded -> end paid",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "pay", await: { event: "payment.succeeded", timeout: { days: 1 } } },
    { id: "paid", end: { reason: "paid" } },
  ],
};

/** Parks on an event, but the deadline wins and takes its own branch. */
export const awaitTimeoutFeature: WorkflowDraft = {
  name: "smoke-await-timeout",
  description: "await with a one-second timeout, branching to `late`",
  trigger: { event: "smoke.request" },
  steps: [
    {
      id: "pay",
      await: { event: "payment.succeeded", timeout: { seconds: 1 }, onTimeout: "late" },
    },
    { id: "paid", end: { reason: "paid" } },
    { id: "late", end: { reason: "timeout" } },
  ],
};
