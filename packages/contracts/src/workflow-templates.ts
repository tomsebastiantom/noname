/**
 * Starter workflow templates offered by the "New workflow" gallery (C1).
 *
 * They are ordinary hand-written documents — no special kind, no hidden field — so the operator can edit every field
 * after copying one into a new workflow. The client keeps the visible copy in the layout labels; these documents are
 * the shipped English defaults and are validated by the server's own publish gate in the seeding tests.
 */
export interface WorkflowStarterTemplate {
  /** Stable gallery id (not a workflow id — the copy gets its own fresh id). */
  id: string;
  name: string;
  description: string;
  document: Record<string, unknown>;
}

export const WORKFLOW_STARTER_TEMPLATES: readonly WorkflowStarterTemplate[] = [
  {
    id: "welcome",
    name: "Welcome new customer",
    description: "Send a welcome email, wait two days, send a follow-up.",
    document: {
      name: "Welcome new customer",
      description: "Send a welcome email, wait two days, send a follow-up.",
      trigger: { event: "workflow.welcome.requested" },
      steps: [
        { id: "welcome", kind: "send", params: { trigger: "welcome", channel: "email" } },
        { id: "followup-wait", kind: "wait", params: { days: 2 } },
        { id: "followup", kind: "send", params: { trigger: "welcome", channel: "email" } },
        { id: "done", kind: "end", params: {} },
      ],
    },
  },
  {
    id: "abandoned-cart",
    name: "Abandoned cart reminder",
    description: "Wait two hours, then send a cart recovery email.",
    document: {
      name: "Abandoned cart reminder",
      description: "Wait two hours, then send a cart recovery email.",
      trigger: { event: "cart.abandoned" },
      steps: [
        { id: "wait", kind: "wait", params: { hours: 2 } },
        { id: "reminder", kind: "send", params: { trigger: "cart.recovery", channel: "email" } },
        { id: "done", kind: "end", params: {} },
      ],
    },
  },
  {
    id: "order-confirmation",
    name: "Order confirmation",
    description: "Send an order confirmation email right after checkout.",
    document: {
      name: "Order confirmation",
      description: "Send an order confirmation email right after checkout.",
      trigger: { event: "order.placed" },
      steps: [
        {
          id: "confirm",
          kind: "send",
          params: { trigger: "order.confirmation", channel: "email" },
        },
        { id: "done", kind: "end", params: {} },
      ],
    },
  },
];
