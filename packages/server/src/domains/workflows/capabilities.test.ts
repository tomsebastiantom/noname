import { describe, expect, it } from "vitest";
import { workflowCapabilities } from "./capabilities";
import {
  stepParametersSchema,
  WORKFLOW_LIMITS,
  WORKFLOW_STEP_SUMMARIES,
  WORKFLOW_STEP_TYPES,
} from "./document";
import { workflowExecutorTypes } from "./runner";

describe("workflow capability manifest (P0 drift gate)", () => {
  const manifest = workflowCapabilities();

  it("lists exactly the step types the schema defines for this version", () => {
    // This is the drift test: the manifest is derived, and if someone hand-adds a step to one list
    // without the other, this fails before a builder can offer a step the validator rejects.
    expect(manifest.steps.map((step) => step.type)).toEqual([...WORKFLOW_STEP_TYPES]);
    expect(manifest.steps).toHaveLength(WORKFLOW_STEP_TYPES.length);
  });

  it("has an executor for every manifest step and no executor the manifest hides (P1 gate)", () => {
    // The other half of the drift gate: a step the manifest publishes must be executable, and an
    // executor must be reachable through the manifest — otherwise the builder offers a dead step.
    expect([...workflowExecutorTypes()].sort()).toEqual([...WORKFLOW_STEP_TYPES].sort());
    expect(new Set(workflowExecutorTypes()).size).toBe(WORKFLOW_STEP_TYPES.length);
  });

  it("has a parameter schema and summary for every step, and no schema for a type not in the list", () => {
    for (const type of WORKFLOW_STEP_TYPES) {
      expect(stepParametersSchema(type)).toBeDefined();
      expect(WORKFLOW_STEP_SUMMARIES[type].length).toBeGreaterThan(0);
    }
    expect(Object.keys(WORKFLOW_STEP_SUMMARIES).sort()).toEqual([...WORKFLOW_STEP_TYPES].sort());
  });

  it("generates JSON Schema, not prose, for each step's parameters", () => {
    for (const step of manifest.steps) {
      expect(step.parameters).toBeTypeOf("object");
      // `wait` is a duration union, so it is anyOf rather than an object; every other step is an object.
      expect(step.type === "wait" ? step.parameters.anyOf : step.parameters.type).toBeDefined();
    }
  });

  it("rejects empty parameters for every step except `end`", () => {
    for (const type of WORKFLOW_STEP_TYPES) {
      const schema = stepParametersSchema(type);
      if (type === "end") {
        expect(schema.safeParse({}).success).toBe(true);
      } else {
        expect(schema.safeParse({}).success).toBe(false);
      }
    }
  });

  it("marks only wait and await as blocking, and the inline driver forbids exactly those", () => {
    const blocking = manifest.steps.filter((step) => step.blocking).map((step) => step.type);
    expect(blocking).toEqual(["wait", "await"]);
    const inline = manifest.drivers.find((driver) => driver.id === "inline");
    expect(inline?.forbids).toEqual(["wait", "await"]);
  });

  it("states the limits the validator enforces", () => {
    expect(manifest.limits).toEqual(WORKFLOW_LIMITS);
    expect(manifest.limits.maxSteps).toBeLessThanOrEqual(100);
    expect(manifest.limits.maxWaitDays).toBe(30);
  });

  it("names the deferred vocabulary with a reason and an unlock, so a rejection can point at it", () => {
    const features = manifest.notYet.map((entry) => entry.feature);
    for (const expected of ["task", "expr", "call"]) {
      expect(features).toContain(expected);
    }
    // Built in v1.1: a deferred list that still names them would tell a builder the opposite of the truth.
    expect(features).not.toContain("transform");
    expect(features).not.toContain("retry");
    expect(features).not.toContain("foreach");
    expect(features).not.toContain("sub-workflow");
    for (const entry of manifest.notYet) {
      expect(entry.reason.length).toBeGreaterThan(0);
      expect(entry.unlock.length).toBeGreaterThan(0);
    }
    // `task` is the RFC-007 decision: present in the manifest's refusals, absent from the steps.
    expect(features).toContain("task");
    expect(manifest.steps.some((step) => step.type === ("task" as never))).toBe(false);
  });

  it("publishes the step modifiers a builder may offer", () => {
    const modifiers = manifest.modifiers.map((modifier) => modifier.name);
    expect(modifiers).toEqual(["retry", "catch"]);
    const retry = manifest.modifiers.find((modifier) => modifier.name === "retry");
    expect(retry?.parameters).toMatchObject({ type: "object" });
    expect(JSON.stringify(retry?.parameters)).toContain("attempts");
  });

  it("is stable across calls (the builder and the agent must read the same answer)", () => {
    expect(workflowCapabilities()).toEqual(manifest);
  });
});
