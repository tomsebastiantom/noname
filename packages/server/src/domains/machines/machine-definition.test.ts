import { describe, expect, it } from "vitest";
import { assertUsableMachineDefinition } from "./machine-definition";
import type { MachineDefinition } from "./ports";

/**
 * The shape check that replaced `machine-config.ts`'s XState normaliser (L31, RFC-WORKFLOW-006 §7 step 6.1).
 *
 * These cases are the deleted suites' cases, re-pointed: `machine-config.test.ts`'s "missing initial state / invalid
 * target / malformed guard" and `machine-actions.test.ts`'s "entry/exit/transition actions are refused". What went away is
 * the half that asserted a *returned XState shape* (`{ id, initial, states: { on, final } }`) — nothing consumes it since
 * the actor builder is deleted, and asserting it now would assert a shape the engine no longer builds.
 *
 * The prototype cases are new (review P2): the check reads the definition with `Object.hasOwn`, because a state named
 * `toString` or a target named `constructor` is not a declared state and `in`/truthiness would answer from the prototype
 * chain. The engine's own target check (`Object.hasOwn(definition.states, computed.toState)`) depends on that being right.
 */

const definition: MachineDefinition = {
  name: "cart",
  initial: "active",
  states: {
    active: {
      on: {
        checkout: {
          target: "awaiting_payment",
          guard: { type: "hasItems", params: { minimum: 1 } },
        },
      },
    },
    awaiting_payment: {
      on: { PAYMENT_SUCCEEDED: { target: "paid" } },
    },
    paid: { final: true },
  },
};

describe("assertUsableMachineDefinition", () => {
  it("accepts a well-formed definition and does not mutate it", () => {
    expect(() => assertUsableMachineDefinition(definition)).not.toThrow();
    expect(definition.states.active.on?.checkout?.target).toBe("awaiting_payment");
  });

  it("refuses a missing initial state", () => {
    expect(() => assertUsableMachineDefinition({ ...definition, initial: "missing" })).toThrow(
      "Initial state missing not found in states",
    );
  });

  it("refuses a transition target the definition does not declare", () => {
    expect(() =>
      assertUsableMachineDefinition({
        ...definition,
        states: { ...definition.states, active: { on: { checkout: { target: "missing" } } } },
      }),
    ).toThrow("does not exist");
  });

  it("refuses a malformed guard reference", () => {
    expect(() =>
      assertUsableMachineDefinition({
        ...definition,
        states: {
          ...definition.states,
          active: { on: { checkout: { target: "awaiting_payment", guard: { type: "" } } } },
        },
      }),
    ).toThrow("Malformed guard");
    expect(() =>
      assertUsableMachineDefinition({
        ...definition,
        states: {
          ...definition.states,
          active: {
            on: {
              checkout: {
                target: "awaiting_payment",
                guard: { type: "hasItems", params: ["not-an-object"] as never },
              },
            },
          },
        },
      }),
    ).toThrow("must be an object");
  });

  it("refuses entry, exit and transition actions the engine would never execute", () => {
    for (const state of [
      { entry: ["send_email"] },
      { exit: ["notify"] },
      { on: { CHECKOUT: { target: "paid", actions: ["charge"] } } },
    ]) {
      expect(() =>
        assertUsableMachineDefinition({
          name: "cart",
          initial: "active",
          states: { active: state as never, paid: { final: true } },
        }),
      ).toThrow(/not executed/);
    }
  });

  it("refuses an action list that is not an array of names", () => {
    expect(() =>
      assertUsableMachineDefinition({
        name: "cart",
        initial: "active",
        states: { active: { entry: "send_email" as never }, paid: { final: true } },
      }),
    ).toThrow("must be an array of names");
  });

  it("does not accept a prototype key as a state or as a transition target", () => {
    // A state named `toString` is reachable only through the prototype chain; a definition that *declares* it is fine...
    const declared: MachineDefinition = {
      name: "proto",
      initial: "toString",
      states: {
        toString: { on: { go: { target: "constructor" } } },
        constructor: { final: true },
      },
    };
    expect(() => assertUsableMachineDefinition(declared)).not.toThrow();

    // ...but naming one that is not declared is not, and `in`/truthiness would have said it was.
    expect(() =>
      assertUsableMachineDefinition({
        name: "proto",
        initial: "toString",
        states: { toString: { on: { go: { target: "hasOwnProperty" } } } },
      }),
    ).toThrow("does not exist");
    expect(() =>
      assertUsableMachineDefinition({
        name: "proto",
        initial: "valueOf",
        states: { start: { on: {} } },
      }),
    ).toThrow("Initial state valueOf not found in states");
  });
});
