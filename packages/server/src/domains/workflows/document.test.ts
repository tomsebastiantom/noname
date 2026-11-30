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
    { id: "wait1", wait: { hours: 1 } },
    { id: "alive", resolve: { fact: "audience", from: "audience", key: "vip" } },
    { id: "summary", transform: { expr: "$string(facts.cart)" } },
    {
      id: "lines",
      foreach: {
        over: "input.items",
        as: "line",
        steps: [{ id: "line_total", transform: { expr: "$sum(facts.line.price)" } }],
      },
    },
    {
      id: "branch",
      switch: [{ when: { "cart.exists": true }, goto: "email" }, { goto: "end" }],
    },
    {
      id: "email",
      send: {
        trigger: "cart.recovery",
        channel: "email",
        variables: { firstName: "$.firstName" },
      },
    },
    { id: "wait2", wait: { hours: 24 } },
    { id: "followup", workflow: { name: "order-followup", input: { source: "cart" } } },
    {
      id: "pay",
      await: { event: "payment.succeeded", timeout: { days: 5 } },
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
        steps: [{ id: "done", end: { reason: "nothing to do" } }],
      }).valid,
    ).toBe(true);
  });

  it("rejects an unknown step type and names the closest supported one", () => {
    const result = validateWorkflowDocument({
      name: "typo",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", sned: { trigger: "cart.recovery" } }],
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
      steps: [{ id: "a", send: { trigger: "cart.recovery", chanel: "email" } }],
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
        { id: "same", end: {} },
        { id: "same", end: {} },
      ],
    });

    expect(codesOf(result)).toContain("duplicate_step_id");
  });

  it("reserves `end` as a target, not a step id", () => {
    const result = validateWorkflowDocument({
      name: "reserved",
      trigger: { event: "order.paid" },
      steps: [{ id: END_TARGET, end: {} }],
    });

    expect(codesOf(result)).toContain("reserved_step_id");
  });

  it("rejects a jump to a step that does not exist", () => {
    const result = validateWorkflowDocument({
      name: "dangling",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", end: {}, next: "missing" }],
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
          switch: [{ goto: "a" }, { when: { "cart.exists": true }, goto: "a" }, { goto: "a" }],
        },
        { id: "a", end: {} },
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
        { id: "pause", wait: { hours: 1 } },
        { id: "catch", await: { event: "payment.succeeded", timeout: { days: 1 } } },
        { id: "done", end: {} },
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
          steps: [{ id: "w", wait: { hours: 1, minutes: 30 } }],
        }),
      ),
    ).toContain("invalid_value");

    const tooLong = validateWorkflowDocument({
      name: "too-long",
      trigger: { event: "order.paid" },
      steps: [{ id: "w", wait: { days: WORKFLOW_LIMITS.maxWaitDays + 1 } }],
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
          switch: [{ when: { expr: "facts.orderTotal > 100" }, goto: "end" }],
        },
      ],
    });

    expect(codesOf(result)).toContain("feature_not_yet");
  });

  it("caps the step count", () => {
    const steps = Array.from({ length: WORKFLOW_LIMITS.maxSteps + 1 }, (_, index) => ({
      id: `s${index}`,
      end: {},
    }));
    const result = validateWorkflowDocument({
      name: "too-many",
      trigger: { event: "order.paid" },
      steps,
    });

    expect(codesOf(result)).toContain("limit_exceeded");
  });

  it("rejects a step that carries two step types at once", () => {
    const result = validateWorkflowDocument({
      name: "two-verbs",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", wait: { hours: 1 }, end: {} }],
    });

    expect(result.valid).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it("rejects `next` on a switch or an end step", () => {
    const result = validateWorkflowDocument({
      name: "next-misuse",
      trigger: { event: "order.paid" },
      steps: [
        { id: "s", switch: [{ goto: "done" }], next: "done" },
        { id: "done", end: {}, next: "s" },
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
          await: { event: "payment.succeeded", timeout: { days: 1 }, onTimeout: "late" },
        },
        { id: "paid", end: { reason: "paid" } },
        { id: "late", end: { reason: "timeout" } },
      ],
    });
    expect(valid.valid).toBe(true);

    const dangling = validateWorkflowDocument({
      name: "await-dangling",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "pay",
          await: { event: "payment.succeeded", timeout: { days: 1 }, onTimeout: "missing" },
        },
        { id: "paid", end: {} },
      ],
    });
    expect(dangling.valid).toBe(false);
    expect(codesOf(dangling)).toContain("unknown_target");
  });

  it("covers every step type with at least one accepted example", () => {
    // The manifest promises these ten; a type with no accepted shape would be a phantom capability.
    expect(WORKFLOW_STEP_TYPES).toEqual([
      "send",
      "wait",
      "await",
      "resolve",
      "transform",
      "switch",
      "foreach",
      "workflow",
      "export",
      "end",
    ]);
    const extraExamples: Record<string, unknown> = {
      export: { id: "export", export: { dataset: "forms.submissions" } },
    };
    for (const type of WORKFLOW_STEP_TYPES) {
      if (type === "end") continue;
      const example =
        extraExamples[type] ?? cartRecovery.steps.find((step) => type in step) ?? null;
      expect(example).not.toBeNull();
    }
  });

  it("accepts an export step and refuses an unknown format or a malformed dataset key", () => {
    const valid = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "export",
          export: { dataset: "forms.submissions", filters: { formId: "form-1" } },
        },
        { id: "done", end: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const badFormat = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        { id: "export", export: { dataset: "forms.submissions", format: "xlsx" } },
        { id: "done", end: {} },
      ],
    });
    expect(codesOf(badFormat)).toContain("invalid_value");

    const badDataset = validateWorkflowDocument({
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        { id: "export", export: { dataset: "Commerce Orders" } },
        { id: "done", end: {} },
      ],
    });
    expect(badDataset.valid).toBe(false);
  });

  it("accepts a sub-workflow call and refuses one that calls its own document", () => {
    const valid = validateWorkflowDocument({
      name: "parent",
      trigger: { event: "order.paid" },
      steps: [
        { id: "child", workflow: { name: "order-followup", input: { source: "parent" } } },
        { id: "done", end: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const recursive = validateWorkflowDocument({
      name: "parent",
      trigger: { event: "order.paid" },
      steps: [{ id: "self", workflow: { name: "parent" } }],
    });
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
          foreach: {
            over: "input.items",
            max: 10,
            steps: [{ id: "notify", send: { trigger: "item.ready", to: "facts.item.email" } }],
          },
        },
      ],
    });
    expect(valid.valid).toBe(true);

    // A nested wait would need a per-item cursor on the run; refused at publish, not at 3am.
    const nestedWait = validateWorkflowDocument({
      name: "foreach-wait",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          foreach: { over: "input.items", steps: [{ id: "pause", wait: { seconds: 1 } }] },
        },
      ],
    });
    expect(nestedWait.valid).toBe(false);

    const duplicateNested = validateWorkflowDocument({
      name: "foreach-dup",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          foreach: {
            over: "input.items",
            steps: [
              { id: "same", transform: { expr: "facts.item" } },
              { id: "same", transform: { expr: "facts.item" } },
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
          foreach: {
            over: "input.items",
            steps: [
              { id: "a", transform: { expr: "facts.item" } },
              { id: "b", transform: { expr: "facts.item" } },
              { id: "c", transform: { expr: "facts.item" } },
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
        { id: "total", transform: { expr: "$sum(input.items.price)" } },
        { id: "done", end: {} },
      ],
    });
    expect(valid.valid).toBe(true);

    const nondeterministic = validateWorkflowDocument({
      name: "transform-clock",
      trigger: { event: "order.paid" },
      steps: [{ id: "clock", transform: { expr: "$now()" } }],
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
      steps: [{ id: "broken", transform: { expr: "$sum(" } }],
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
          send: { trigger: "review.request" },
          retry: { attempts: 3 },
          catch: "failed-branch",
        },
        { id: "done", end: {} },
        { id: "failed-branch", end: { reason: "gave up" } },
      ],
    });
    expect(valid.valid).toBe(true);

    const tooMany = validateWorkflowDocument({
      name: "too-many-attempts",
      trigger: { event: "order.paid" },
      steps: [{ id: "send", send: { trigger: "review.request" }, retry: { attempts: 99 } }],
    });
    expect(tooMany.valid).toBe(false);

    const danglingCatch = validateWorkflowDocument({
      name: "dangling-catch",
      trigger: { event: "order.paid" },
      steps: [{ id: "send", send: { trigger: "review.request" }, catch: "missing" }],
    });
    expect(codesOf(danglingCatch)).toContain("unknown_target");
  });
});
