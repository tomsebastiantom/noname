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

/** A pure mapping over the run input, then a branch on the mapped fact. */
export const transformFeature: WorkflowDraft = {
  name: "smoke-transform",
  description: "$sum the order items and branch on the total",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "total", transform: { expr: "$sum(input.items.price)" } },
    {
      id: "branch",
      switch: [
        { when: { total: { gte: 40 } }, goto: "big" },
        { goto: "end" },
      ],
    },
    { id: "big", end: { reason: "big order" } },
  ],
};

/** The notify stub fails the first attempt; the step's retry is what makes the run succeed. */
export const retryFeature: WorkflowDraft = {
  name: "smoke-retry",
  description: "send with two attempts against a flaky provider",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "send", send: { trigger: "smoke.flaky" }, retry: { attempts: 2 } },
    { id: "done", end: { reason: "sent" } },
  ],
};

/** One send per line, to the line's own address. */
export const foreachFeature: WorkflowDraft = {
  name: "smoke-foreach",
  description: "bounded loop: send each line to facts.item.email",
  trigger: { event: "smoke.request" },
  steps: [
    {
      id: "lines",
      foreach: {
        over: "input.lines",
        max: 5,
        steps: [{ id: "notify", send: { trigger: "smoke.line", to: "facts.item.email" } }],
      },
    },
    { id: "done", end: { reason: "all sent" } },
  ],
};

/** The callee: a small non-blocking sequence a parent can compose. */
export const childFeature: WorkflowDraft = {
  name: "smoke-child",
  description: "transform then end — safe to call as a sub-workflow",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "mark", transform: { expr: "'child-ok'" } },
    { id: "done", end: { reason: "child done" } },
  ],
};

/** The parent: one `workflow` step that runs the callee as a linked child run. */
export const parentFeature: WorkflowDraft = {
  name: "smoke-parent",
  description: "call smoke-child and record the child result",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "child", workflow: { name: "smoke-child", input: { source: "smoke" } } },
    { id: "done", end: { reason: "parent done" } },
  ],
};
