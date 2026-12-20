import { describe, expect, it } from "vitest";
import {
  END_TARGET,
  validateWorkflowDocument,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_TYPES,
  type WorkflowIssue,
  type WorkflowValidationResult,
} from "./document";

function issuesOf(result: WorkflowValidationResult): WorkflowIssue[] {
  return result.issues;
}

function codesOf(result: WorkflowValidationResult): string[] {
  return issuesOf(result).map((issue) => issue.code);
}

const cartRecovery = {
  name: "cart-recovery",
  trigger: { event: "cart.abandoned" },
  steps: [
    { id: "wait1", kind: "wait", params: { hours: 1 } },
    { id: "alive", kind: "resolve", params: { fact: "audience", from: "audience", key: "vip" } },
    { id: "summary", kind: "transform", params: { expr: "$string(facts.cart)" } },
    {
      id: "lines",
      kind: "foreach",
      params: {
        over: "input.items",
        as: "line",
        steps: [
          { id: "line_total", kind: "transform", params: { expr: "$sum(facts.line.price)" } },
        ],
      },
    },
    {
      id: "branch",
      kind: "switch",
      params: [{ when: { "cart.exists": true }, goto: "email" }, { goto: "end" }],
    },
    {
      id: "email",
      kind: "send",
      params: {
        trigger: "cart.recovery",
        channel: "email",
        variables: { firstName: "$.firstName" },
      },
    },
    { id: "wait2", kind: "wait", params: { hours: 24 } },
    {
      id: "followup",
      kind: "workflow",
      params: { workflowId: "44444444-4444-4444-8444-444444444444", input: { source: "cart" } },
    },
    {
      id: "pay",
      kind: "await",
      params: { event: "payment.succeeded", timeout: { days: 5 } },
    },
  ],
};

describe("workflow document grammar (P0)", () => {
  it("accepts the cart-recovery shape and normalises it", () => {
    const result = validateWorkflowDocument(cartRecovery);

    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error(JSON.stringify(result.issues));
    expect(result.document.name).toBe("cart-recovery");
    expect(result.document.steps.map((step) => step.id)).toEqual([
      "wait1",
      "alive",
      "summary",
      "lines",
      "branch",
      "email",
      "wait2",
      "followup",
      "pay",
    ]);
  });

  it("accepts the minimal one-step document", () => {
    expect(
      validateWorkflowDocument({
        name: "ping",
        trigger: { event: "order.paid" },
        steps: [{ id: "done", kind: "end", params: { reason: "nothing to do" } }],
      }).valid,
    ).toBe(true);
  });

  it("rejects an unknown step type and names the closest supported one", () => {
    const result = validateWorkflowDocument({
      name: "typo",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", kind: "sned", params: { trigger: "cart.recovery" } }],
    });

    expect(result.valid).toBe(false);
    expect(codesOf(result)).toContain("unknown_step_type");
    const issue = issuesOf(result).find((entry) => entry.code === "unknown_step_type");
    expect(issue?.closest).toBe("send");
    expect(issue?.message).toContain("sned");
  });

  it("rejects a misspelled parameter and lists what the step accepts", () => {
    const result = validateWorkflowDocument({
      name: "param-typo",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", kind: "send", params: { trigger: "cart.recovery", chanel: "email" } }],
    });

    expect(result.valid).toBe(false);
    const issue = issuesOf(result).find((entry) => entry.code === "unknown_parameter");
    expect(issue?.closest).toBe("channel");
    expect(issue?.message).toContain("did you mean");
  });

  it("rejects duplicate step ids", () => {
    const result = validateWorkflowDocument({
      name: "dup",
      trigger: { event: "order.paid" },
      steps: [
        { id: "same", kind: "end", params: {} },
        { id: "same", kind: "end", params: {} },
      ],
    });

    expect(codesOf(result)).toContain("duplicate_step_id");
  });

  it("reserves `end` as a target, not a step id", () => {
    const result = validateWorkflowDocument({
      name: "reserved",
      trigger: { event: "order.paid" },
      steps: [{ id: END_TARGET, kind: "end", params: {} }],
    });

    expect(codesOf(result)).toContain("reserved_step_id");
  });

  it("rejects a jump to a step that does not exist", () => {
    const result = validateWorkflowDocument({
      name: "dangling",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", kind: "end", params: {}, next: "missing" }],
    });

    expect(codesOf(result)).toContain("unknown_target");
  });

  it("requires the switch default to be single and last", () => {
    const result = validateWorkflowDocument({
      name: "switch-shape",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "s",
          kind: "switch",
          params: [{ goto: "a" }, { when: { "cart.exists": true }, goto: "a" }, { goto: "a" }],
        },
        { id: "a", kind: "end", params: {} },
      ],
    });

    expect(codesOf(result)).toContain("multiple_switch_defaults");
    expect(codesOf(result)).toContain("switch_default_not_last");
  });

  it("rejects wait and await on the inline driver, leaves them valid on durable", () => {
    const document = {
      name: "inline",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pause", kind: "wait", params: { hours: 1 } },
        {
          id: "catch",
          kind: "await",
          params: { event: "payment.succeeded", timeout: { days: 1 } },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };

    const inline = validateWorkflowDocument(document, { driver: "inline" });
    expect(inline.valid).toBe(false);
    expect(codesOf(inline).filter((code) => code === "inline_driver_cannot_block")).toHaveLength(2);

    expect(validateWorkflowDocument(document, { driver: "durable" }).valid).toBe(true);
  });

  it("rejects a duration with two units and one beyond the maximum", () => {
    expect(
      codesOf(
        validateWorkflowDocument({
          name: "two-units",
          trigger: { event: "order.paid" },
          steps: [{ id: "w", kind: "wait", params: { hours: 1, minutes: 30 } }],
        }),
      ),
    ).toContain("invalid_value");

    const tooLong = validateWorkflowDocument({
      name: "too-long",
      trigger: { event: "order.paid" },
      steps: [{ id: "w", kind: "wait", params: { days: WORKFLOW_LIMITS.maxWaitDays + 1 } }],
    });
    expect(tooLong.valid).toBe(false);
    expect(tooLong.issues.length).toBeGreaterThan(0);
  });

  it("rejects an expression condition instead of treating `expr` as a fact", () => {
    const result = validateWorkflowDocument({
      name: "expr",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "s",
          kind: "switch",
          params: [{ when: { expr: "facts.orderTotal > 100" }, goto: "end" }],
        },
      ],
    });

    expect(codesOf(result)).toContain("feature_not_yet");
  });

  it("caps the step count", () => {
    const steps = Array.from({ length: WORKFLOW_LIMITS.maxSteps + 1 }, (_, index) => ({
      id: `s${index}`,
      kind: "end",
      params: {},
    }));
    const result = validateWorkflowDocument({
      name: "too-many",
      trigger: { event: "order.paid" },
      steps,
    });

    expect(codesOf(result)).toContain("limit_exceeded");
  });

  it("rejects the old property-keyed step instead of accepting a step with no kind", () => {
    // The legacy `{ send: {...} }` shape must fail loudly: a step without a discriminant is a
    // document written against the previous grammar, not a step the runner should guess at.
    const result = validateWorkflowDocument({
      name: "legacy-shape",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", send: { trigger: "cart.recovery" } }],
    });

    expect(result.valid).toBe(false);
    expect(codesOf(result)).toContain("missing_parameter");
    expect(
      issuesOf(result)
        .map((issue) => issue.message)
        .join(" "),
    ).toContain("kind");
  });

  it("rejects `next` on a switch or an end step", () => {
    const result = validateWorkflowDocument({
      name: "next-misuse",
      trigger: { event: "order.paid" },
      steps: [
        { id: "s", kind: "switch", params: [{ goto: "done" }], next: "done" },
        { id: "done", kind: "end", params: {}, next: "s" },
      ],
    });

    expect(result.valid).toBe(false);
    expect(codesOf(result)).toContain("invalid_value");
  });

  it("accepts an await deadline target and rejects one that does not exist", () => {
    const valid = validateWorkflowDocument({
      name: "await-branch",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "pay",
          kind: "await",
          params: { event: "payment.succeeded", timeout: { days: 1 }, onTimeout: "late" },
        },
        { id: "paid", kind: "end", params: { reason: "paid" } },
        { id: "late", kind: "end", params: { reason: "timeout" } },
      ],
    });
    expect(valid.valid).toBe(true);

    const dangling = validateWorkflowDocument({
      name: "await-dangling",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "pay",
          kind: "await",
          params: { event: "payment.succeeded", timeout: { days: 1 }, onTimeout: "missing" },
        },
        { id: "paid", kind: "end", params: {} },
      ],
    });
    expect(dangling.valid).toBe(false);
    expect(codesOf(dangling)).toContain("unknown_target");
  });

  it("accepts an example of every published kind, so no kind is a phantom capability", () => {
    // Every kind the union publishes must have an accepted shape; one without would be a step the
    // manifest offers and the validator rejects. `cartRecovery` covers seven of them, so only the
    // two it does not use are spelled here.
    const examples = new Map(cartRecovery.steps.map((step) => [step.kind, step]));
    examples.set("export", {
      id: "export",
      kind: "export",
      params: { dataset: "forms.submissions" },
    });
    examples.set("end", { id: "finish", kind: "end", params: { reason: "done" } });
    examples.set("agent", {
      id: "agent",
      kind: "agent",
      params: { agentType: "site_builder", prompt: "Draft the landing page" },
    });

    expect([...examples.keys()].sort()).toEqual([...WORKFLOW_STEP_TYPES].sort());
    const result = validateWorkflowDocument({
      name: "all-kinds",
      trigger: { event: "order.paid" },
      steps: [...examples.values()],
    });
    expect(result.issues).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("accepts an export step and refuses an unknown format or a malformed dataset key", () => {
    const valid = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "export",
          kind: "export",
          params: { dataset: "forms.submissions", filters: { formId: "form-1" } },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const badFormat = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        { id: "export", kind: "export", params: { dataset: "forms.submissions", format: "xlsx" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(codesOf(badFormat)).toContain("invalid_value");

    const badDataset = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        { id: "export", kind: "export", params: { dataset: "Commerce Orders" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(badDataset.valid).toBe(false);
  });

  it("accepts a sub-workflow call and refuses one that calls its own document", () => {
    const valid = validateWorkflowDocument({
      name: "parent",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "child",
          kind: "workflow",
          params: {
            workflowId: "44444444-4444-4444-8444-444444444444",
            input: { source: "parent" },
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const recursive = validateWorkflowDocument(
      {
        name: "parent",
        trigger: { event: "order.paid" },
        steps: [
          {
            id: "self",
            kind: "workflow",
            params: { workflowId: "55555555-5555-4555-8555-555555555555" },
          },
        ],
      },
      { selfWorkflowId: "55555555-5555-4555-8555-555555555555" },
    );
    expect(recursive.valid).toBe(false);
    expect(
      issuesOf(recursive)
        .map((issue) => issue.message)
        .join(" "),
    ).toContain("cannot call itself");
  });

  it("accepts a bounded foreach and rejects the shapes v1 refuses", () => {
    const valid = validateWorkflowDocument({
      name: "foreach-ok",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.items",
            max: 10,
            steps: [
              {
                id: "notify",
                kind: "send",
                params: { trigger: "item.ready", to: "facts.item.email" },
              },
            ],
          },
        },
      ],
    });
    expect(valid.valid).toBe(true);

    // A nested wait is accepted on the durable driver (RFC-004 §7's gap, closed): the runner parks the loop with a
    // per-item cursor, so there is nothing left for publish to refuse.
    const nestedWait = validateWorkflowDocument({
      name: "foreach-wait",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.items",
            steps: [
              {
                id: "notify",
                kind: "send",
                params: { trigger: "item.ready", to: "facts.item.email" },
              },
              { id: "pause", kind: "wait", params: { seconds: 1 } },
            ],
          },
        },
      ],
    });
    expect(nestedWait.valid).toBe(true);

    // ...but an inline run cannot park, and a nested wait is still a park: refused at publish with the nested path.
    const inlineNestedWait = validateWorkflowDocument(
      {
        name: "foreach-wait-inline",
        trigger: { event: "order.paid" },
        steps: [
          {
            id: "lines",
            kind: "foreach",
            params: {
              over: "input.items",
              steps: [{ id: "pause", kind: "wait", params: { seconds: 1 } }],
            },
          },
        ],
      },
      { driver: "inline" },
    );
    expect(codesOf(inlineNestedWait)).toContain("inline_driver_cannot_block");
    expect(issuesOf(inlineNestedWait).map((issue) => issue.path)).toContain(
      "steps[0].params.steps[0]",
    );

    // The other RFC-004 §7 gap is still refused: `await` inside a loop is not in the nestable tier.
    const nestedAwait = validateWorkflowDocument({
      name: "foreach-await",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.items",
            steps: [
              {
                id: "answer",
                kind: "await",
                params: { event: "review.submitted", timeout: { days: 1 } },
              },
            ],
          },
        },
      ],
    });
    expect(nestedAwait.valid).toBe(false);

    const duplicateNested = validateWorkflowDocument({
      name: "foreach-dup",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.items",
            steps: [
              { id: "same", kind: "transform", params: { expr: "facts.item" } },
              { id: "same", kind: "transform", params: { expr: "facts.item" } },
            ],
          },
        },
      ],
    });
    expect(codesOf(duplicateNested)).toContain("duplicate_step_id");

    // 100 items x 3 steps = 300 > the 200 ceiling.
    const tooMuch = validateWorkflowDocument({
      name: "foreach-big",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.items",
            steps: [
              { id: "a", kind: "transform", params: { expr: "facts.item" } },
              { id: "b", kind: "transform", params: { expr: "facts.item" } },
              { id: "c", kind: "transform", params: { expr: "facts.item" } },
            ],
          },
        },
      ],
    });
    expect(codesOf(tooMuch)).toContain("limit_exceeded");
  });

  it("accepts a pure transform and rejects a non-deterministic or unparsable one", () => {
    const valid = validateWorkflowDocument({
      name: "transform",
      trigger: { event: "order.paid" },
      steps: [
        { id: "total", kind: "transform", params: { expr: "$sum(input.items.price)" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const nondeterministic = validateWorkflowDocument({
      name: "transform-clock",
      trigger: { event: "order.paid" },
      steps: [{ id: "clock", kind: "transform", params: { expr: "$now()" } }],
    });
    expect(nondeterministic.valid).toBe(false);
    expect(
      issuesOf(nondeterministic)
        .map((issue) => issue.message)
        .join(" "),
    ).toContain("pure mapping");

    const unparsable = validateWorkflowDocument({
      name: "transform-broken",
      trigger: { event: "order.paid" },
      steps: [{ id: "broken", kind: "transform", params: { expr: "$sum(" } }],
    });
    expect(unparsable.valid).toBe(false);
    expect(
      issuesOf(unparsable)
        .map((issue) => issue.message)
        .join(" "),
    ).toContain("does not parse");
  });

  it("accepts retry/catch modifiers and rejects a catch target that does not exist", () => {
    const valid = validateWorkflowDocument({
      name: "retryable",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "send",
          kind: "send",
          params: { trigger: "review.request" },
          retry: { attempts: 3 },
          catch: "failed-branch",
        },
        { id: "done", kind: "end", params: {} },
        { id: "failed-branch", kind: "end", params: { reason: "gave up" } },
      ],
    });
    expect(valid.valid).toBe(true);

    const tooMany = validateWorkflowDocument({
      name: "too-many-attempts",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "send",
          kind: "send",
          params: { trigger: "review.request" },
          retry: { attempts: 99 },
        },
      ],
    });
    expect(tooMany.valid).toBe(false);

    const danglingCatch = validateWorkflowDocument({
      name: "dangling-catch",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" }, catch: "missing" },
      ],
    });
    expect(codesOf(danglingCatch)).toContain("unknown_target");
  });
});
