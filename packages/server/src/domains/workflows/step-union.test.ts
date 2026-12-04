import { describe, expect, it } from "vitest";
import {
  validateWorkflowDocument,
  WORKFLOW_STEP_TYPES,
  WORKFLOW_STEP_VARIANTS,
  workflowStepSchema,
  workflowStepVariant,
} from "./document";

/**
 * SRV-EX-11: a step is a **discriminated union on `kind`**, and the discriminant is what selects the
 * variant. This file is the contract test for that shape — the one the property-keyed
 * `{ send: {...} } | { wait: {...} }` form could not state, because there the step type was inferred
 * from which key happened to be present.
 */
describe("workflow step union (SRV-EX-11)", () => {
  it("selects the variant from the step's own kind, in both directions", () => {
    // `send` parameters under `kind: "send"` are accepted...
    expect(
      workflowStepSchema.safeParse({ id: "s", kind: "send", params: { trigger: "cart.recovery" } })
        .success,
    ).toBe(true);
    // ...and the same parameters under `kind: "wait"` are rejected: the kind picked the variant, the
    // parameters did not pick the kind. A silent no-op would accept both.
    expect(
      workflowStepSchema.safeParse({ id: "s", kind: "wait", params: { trigger: "cart.recovery" } })
        .success,
    ).toBe(false);
    // Symmetrically, a duration under `kind: "send"` is not a send.
    expect(
      workflowStepSchema.safeParse({ id: "s", kind: "send", params: { hours: 1 } }).success,
    ).toBe(false);
    expect(
      workflowStepSchema.safeParse({ id: "s", kind: "wait", params: { hours: 1 } }).success,
    ).toBe(true);
  });

  it("is a discriminated union on `kind`, so an unknown kind fails as a discriminator", () => {
    // The union discriminates on the field itself: an unknown value never reaches a branch, and a
    // step without the field is not silently treated as some default kind.
    expect(workflowStepSchema.def.discriminator).toBe("kind");
    expect(workflowStepSchema.safeParse({ id: "s", kind: "sned", params: {} }).success).toBe(false);
    expect(workflowStepSchema.safeParse({ id: "s", params: {} }).success).toBe(false);
    // `params` is not optional either: a step with a kind and no parameters is incomplete.
    expect(workflowStepSchema.safeParse({ id: "s", kind: "send" }).success).toBe(false);
  });

  it("reports an unknown kind as a step-type issue with the closest supported name", () => {
    const result = validateWorkflowDocument({
      name: "unknown-kind",
      trigger: { event: "order.paid" },
      steps: [{ id: "s", kind: "sned", params: { trigger: "cart.recovery" } }],
    });

    expect(result.valid).toBe(false);
    expect(result.issues[0]?.code).toBe("unknown_step_type");
    expect(result.issues[0]?.closest).toBe("send");
    expect(result.document).toBeNull();
  });

  it("publishes one variant per kind, and every kind has one", () => {
    // The list is the union: no kind is spelled anywhere else, so the two cannot disagree.
    expect(WORKFLOW_STEP_VARIANTS.map((variant) => variant.kind)).toEqual([...WORKFLOW_STEP_TYPES]);
    expect(new Set(WORKFLOW_STEP_TYPES).size).toBe(WORKFLOW_STEP_TYPES.length);
    for (const kind of WORKFLOW_STEP_TYPES) {
      expect(workflowStepVariant(kind).kind).toBe(kind);
      // Each variant's parameter schema is the one its document branch validates against.
      expect(workflowStepVariant(kind).parameters).toBeDefined();
    }
  });
});
