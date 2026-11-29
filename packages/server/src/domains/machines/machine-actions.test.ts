import { describe, expect, it } from "vitest";
import { normalizeMachineDefinition } from "./machine-config";

function definition(overrides: Record<string, unknown> = {}) {
  return {
    name: "cart",
    initial: "active",
    states: {
      active: { on: { CHECKOUT: { target: "ordered" } } },
      ordered: { final: true },
    },
    ...overrides,
  } as never;
}

describe("machine actions", () => {
  it("rejects entry actions the engine would never execute", () => {
    const withEntry = definition({
      states: {
        active: { entry: ["send_email"], on: { CHECKOUT: { target: "ordered" } } },
        ordered: { final: true },
      },
    });

    expect(() => normalizeMachineDefinition(withEntry)).toThrowError(/not executed/);
  });

  it("rejects exit actions", () => {
    const withExit = definition({
      states: {
        active: { exit: ["notify"], on: { CHECKOUT: { target: "ordered" } } },
        ordered: { final: true },
      },
    });

    expect(() => normalizeMachineDefinition(withExit)).toThrowError(/not executed/);
  });

  it("rejects transition actions", () => {
    const withTransitionActions = definition({
      states: {
        active: { on: { CHECKOUT: { target: "ordered", actions: ["charge"] } } },
        ordered: { final: true },
      },
    });

    expect(() => normalizeMachineDefinition(withTransitionActions)).toThrowError(/not executed/);
  });

  it("still normalizes a machine that declares no actions", () => {
    const normalized = normalizeMachineDefinition(definition());

    expect(normalized.states.active.on.CHECKOUT).toEqual({ target: "ordered" });
    expect(normalized.states.active).not.toHaveProperty("entry");
  });
});
