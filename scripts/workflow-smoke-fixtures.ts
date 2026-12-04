import type { WorkflowDocument } from "../packages/server/src/domains/workflows/document";

export type WorkflowDraft = WorkflowDocument;

/** send -> switch on the delivery fact -> end. */
export const linearFeature: WorkflowDraft = {
  name: "smoke-linear",
  description: "send -> switch on the delivery fact -> end",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "send", kind: "send", params: { trigger: "review.request" } },
    {
      id: "branch",
      kind: "switch",
      params: [
        { when: { "send.deliveryId": { exists: true } }, goto: "done" },
        { goto: "end" },
      ],
    },
    { id: "done", kind: "end", params: { reason: "delivered" } },
  ],
};

/** Two sends with a one-second wait between them — the restart-survival case. */
export const durableFeature: WorkflowDraft = {
  name: "smoke-durable",
  description: "send -> wait one second -> send",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "first", kind: "send", params: { trigger: "smoke.first" } },
    { id: "pause", kind: "wait", params: { seconds: 1 } },
    { id: "second", kind: "send", params: { trigger: "smoke.second" } },
  ],
};

/** Parks on an event; the event is what finishes it. */
export const awaitEventFeature: WorkflowDraft = {
  name: "smoke-await-event",
  description: "await payment.succeeded -> end paid",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { days: 1 } } },
    { id: "paid", kind: "end", params: { reason: "paid" } },
  ],
};

/** Parks on an event, but the deadline wins and takes its own branch. */
export const awaitTimeoutFeature: WorkflowDraft = {
  name: "smoke-await-timeout",
  description: "await with a one-second timeout, branching to `late`",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { seconds: 1 }, onTimeout: "late" } },
    { id: "paid", kind: "end", params: { reason: "paid" } },
    { id: "late", kind: "end", params: { reason: "timeout" } },
  ],
};

/** A pure mapping over the run input, then a branch on the mapped fact. */
export const transformFeature: WorkflowDraft = {
  name: "smoke-transform",
  description: "$sum the order items and branch on the total",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "total", kind: "transform", params: { expr: "$sum(input.items.price)" } },
    {
      id: "branch",
      kind: "switch",
      params: [
        { when: { total: { gte: 40 } }, goto: "big" },
        { goto: "end" },
      ],
    },
    { id: "big", kind: "end", params: { reason: "big order" } },
  ],
};

/** The notify stub fails the first attempt; the step's retry is what makes the run succeed. */
export const retryFeature: WorkflowDraft = {
  name: "smoke-retry",
  description: "send with two attempts against a flaky provider",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "send", kind: "send", params: { trigger: "smoke.flaky" }, retry: { attempts: 2 } },
    { id: "done", kind: "end", params: { reason: "sent" } },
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
      kind: "foreach",
      params: {
        over: "input.lines",
        max: 5,
        steps: [{ id: "notify", kind: "send", params: { trigger: "smoke.line", to: "facts.item.email" } }],
      },
    },
    { id: "done", kind: "end", params: { reason: "all sent" } },
  ],
};

/** The callee: a small non-blocking sequence a parent can compose. */
export const childFeature: WorkflowDraft = {
  name: "smoke-child",
  description: "transform then end — safe to call as a sub-workflow",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "mark", kind: "transform", params: { expr: "'child-ok'" } },
    { id: "done", kind: "end", params: { reason: "child done" } },
  ],
};

/** The parent: one `workflow` step that runs the callee as a linked child run. */
export const parentFeature: WorkflowDraft = {
  name: "smoke-parent",
  description: "call smoke-child and record the child result",
  trigger: { event: "smoke.request" },
  steps: [
    { id: "child", kind: "workflow", params: { name: "smoke-child", input: { source: "smoke" } } },
    { id: "done", kind: "end", params: { reason: "parent done" } },
  ],
};
