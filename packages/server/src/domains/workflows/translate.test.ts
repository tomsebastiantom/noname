import type { AggregateTypeDefinition } from "@noname/contracts";
import {
  cartAggregateType,
  inventoryAggregateType,
} from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { canonicalJson } from "./canonical";
import { validateWorkflowDocument } from "./document";
import { compileTransformExpression } from "./expressions";
import {
  AggregateTypeTranslationError,
  compareCodepoints,
  TRANSLATED_EFFECT_EXPR,
  TRANSLATED_REASON_PREFIX,
  type TranslatedCondition,
  type TranslationDifferenceCode,
  translateAggregateTypeDefinition,
  translateAggregateTypeEvent,
  translatedDocumentName,
  workflowEventName,
} from "./translate";

/**
 * A5b (L28) — translator unit cases.
 *
 * The golden case pins the *documented* shape (RFC-006 §3), not merely "something valid": the shape is the contract a
 * reader, the parity harness and the L29 caller all depend on, so a change to it should have to change this test.
 */

const simple: AggregateTypeDefinition = {
  name: "simple",
  initial: "start",
  states: {
    start: { on: { go: { target: "done" } } },
    done: { final: true },
  },
};

const guarded: AggregateTypeDefinition = {
  name: "payout",
  initial: "waiting",
  version: 4,
  states: {
    waiting: {
      on: {
        approve: {
          target: "paid",
          // The engine hands the guard `{...guard.params, ...event.params}`; both halves must be materialised.
          guard: { type: "payout.limits.ok", params: { limit: 10, currency: "cad" } },
        },
        cancel: { target: "cancelled" },
      },
    },
    paid: { final: true },
    cancelled: { final: true },
  },
};

const limitsGuard = {
  guard: "payout.limits.ok",
  kind: "condition" as const,
  condition: { "guard_waiting.limit": { gte: 10 } },
};

function errorFrom(run: () => unknown): AggregateTypeTranslationError {
  try {
    run();
  } catch (error) {
    if (error instanceof AggregateTypeTranslationError) return error;
    throw error;
  }
  throw new Error("expected an AggregateTypeTranslationError");
}

describe("translating an aggregate definition", () => {
  it("emits the documented document shape", () => {
    const translated = translateAggregateTypeDefinition(simple);

    expect(translated.documents).toHaveLength(1);
    expect(translated.documents[0]?.document).toEqual({
      name: "simple-go",
      description:
        'Translated from aggregate definition "simple" v1 (initial: start) for event "go". Input: { state, params, context }; the merged context is the effect_<state> fact.',
      trigger: { event: "go" },
      steps: [
        {
          id: "dispatch",
          kind: "switch",
          params: [{ when: { state: "start" }, goto: "effect_start" }, { goto: "rejected" }],
        },
        {
          id: "effect_start",
          kind: "transform",
          params: { expr: "$merge([input.context, input.params])" },
          next: "settle_done",
        },
        { id: "settle_done", kind: "end", params: { reason: "machine-final:done" } },
        {
          id: "rejected",
          kind: "transform",
          params: { expr: '$error("Event go was rejected in state " & input.state)' },
          next: "end",
        },
      ],
    });
  });

  /**
   * Round 3's P0, pinned as a shape: the switch executor's scope is `{ ...input, ...facts }`, so the selector is the
   * **top-level** key `state`. `input.state` resolves to `input.input.state` and matches nothing; every document then
   * falls through to its rejection step, which validation and parity cannot see. `translate-execution.test.ts` is the
   * read that can.
   */
  it("selects the state by its top-level path, which is the runner's switch scope", () => {
    const dispatch = translateAggregateTypeDefinition(simple).documents[0]?.document.steps[0];
    if (dispatch?.kind !== "switch")
      throw new Error("a translated document starts with its dispatch");

    expect(dispatch.params[0]?.when).toEqual({ state: "start" });
    expect(Object.keys(dispatch.params[0]?.when ?? {})).toEqual(["state"]);
    // The paths the two scopes use, stated once: a switch is top-level; a transform is `{ facts, input }`.
    expect(TRANSLATED_EFFECT_EXPR).toContain("input.context");
  });

  it("is deterministic and canonical: key order in the definition cannot change the documents", () => {
    const reordered: AggregateTypeDefinition = {
      states: {
        done: { final: true },
        start: { on: { go: { target: "done" } } },
      },
      initial: "start",
      name: "simple",
    };

    const first = translateAggregateTypeDefinition(simple);
    const second = translateAggregateTypeDefinition(reordered);

    expect(canonicalJson(second.documents)).toBe(canonicalJson(first.documents));
    expect(second.documents.map((entry) => entry.fingerprint)).toEqual(
      first.documents.map((entry) => entry.fingerprint),
    );
    // Re-translating the same definition cannot mint a new document: the backfill's idempotency depends on this.
    expect(translateAggregateTypeDefinition(simple).documents[0]?.fingerprint).toBe(
      first.documents[0]?.fingerprint,
    );
  });

  it("preserves the definition version in the identity, the description and the report", () => {
    const translated = translateAggregateTypeDefinition(guarded, { guards: [limitsGuard] });

    expect(translated.report.version).toBe(4);
    expect(translated.documents.map((entry) => entry.identity).sort()).toEqual([
      "payout/v4/approve",
      "payout/v4/cancel",
    ]);
    expect(translated.documents[0]?.document.description).toContain('"payout" v4');
  });

  it("writes the aggregate type's context merge as the one canonical effect expression", async () => {
    const effect = compileTransformExpression(TRANSLATED_EFFECT_EXPR);
    const merged = await effect.evaluate({
      facts: {},
      input: { context: { total: 1, keep: true }, params: { total: 2 } },
    });

    // The engine's `assign` spreads the event's params over the context: params win, other keys survive.
    expect(merged).toEqual({ total: 2, keep: true });
    expect(await effect.evaluate({ facts: {}, input: {} })).toEqual({});
  });

  it("fails the run on a rejected transition instead of ending it successfully", async () => {
    const rejected = translateAggregateTypeDefinition(simple).documents[0]?.document.steps.find(
      (step) => step.id === "rejected",
    );
    expect(rejected?.kind).toBe("transform");
    if (rejected?.kind !== "transform") throw new Error("the rejection step must be a transform");

    const expression = compileTransformExpression(rejected.params.expr);
    // The aggregate throws `Event go was rejected in state start`; the document raises the same sentence, and the runner
    // turns a throwing transform into a failed run — never a `done` with a reason.
    await expect(expression.evaluate({ facts: {}, input: { state: "start" } })).rejects.toThrow(
      "Event go was rejected in state start",
    );
  });

  it("materialises the effective guard params and gates on the declared equivalence", () => {
    const translated = translateAggregateTypeDefinition(guarded, { guards: [limitsGuard] });
    const document = translated.documents.find((entry) => entry.event === "approve")?.document;
    const steps = document?.steps ?? [];

    // Canonical key order inside the params literal, so two definitions that differ only in key order agree.
    expect(steps.find((step) => step.id === "guard_waiting")).toMatchObject({
      kind: "transform",
      params: { expr: '$merge([{"currency":"cad","limit":10}, input.params])' },
      next: "gate_waiting",
    });
    expect(steps.find((step) => step.id === "gate_waiting")).toMatchObject({
      kind: "switch",
      params: [{ when: limitsGuard.condition, goto: "effect_waiting" }, { goto: "rejected" }],
    });
    // A declarative condition is evaluated by the gate itself: no evaluation step.
    expect(steps.some((step) => step.id === "check_waiting")).toBe(false);
    expect(translated.report.guardCount).toBe(1);
  });

  it("evaluates an expression equivalence in its own step and switches on the result", () => {
    const translated = translateAggregateTypeDefinition(guarded, {
      guards: [
        { guard: "payout.limits.ok", kind: "expression", expr: "facts.guard_waiting.limit >= 10" },
      ],
    });
    const steps =
      translated.documents.find((entry) => entry.event === "approve")?.document.steps ?? [];

    expect(steps.find((step) => step.id === "guard_waiting")).toMatchObject({
      next: "check_waiting",
    });
    expect(steps.find((step) => step.id === "check_waiting")).toMatchObject({
      kind: "transform",
      params: { expr: "facts.guard_waiting.limit >= 10" },
      next: "gate_waiting",
    });
    expect(steps.find((step) => step.id === "gate_waiting")).toMatchObject({
      kind: "switch",
      params: [{ when: { check_waiting: true }, goto: "effect_waiting" }, { goto: "rejected" }],
    });
  });

  it("renames events to the grammar's lower-case vocabulary, and says so", () => {
    const translated = translateAggregateTypeDefinition(cartAggregateType, {
      guards: [{ guard: "commerce.payment.matches-checkout", kind: "expression", expr: "true" }],
    });

    expect(translated.report.events).toContainEqual({
      aggregate: "addToCart",
      workflow: "addtocart",
      renamed: true,
    });
    expect(translated.report.events).toContainEqual({
      aggregate: "checkout",
      workflow: "checkout",
      renamed: false,
    });
    expect(translated.documents.map((entry) => entry.document.trigger.event)).toContain(
      "addtocart",
    );
    expect(differenceCodes(translated.report.differences)).toContain("event_renamed");
  });

  it("normalises an aggregate name the grammar's document-name rule cannot carry", () => {
    const translated = translateAggregateTypeDefinition(inventoryAggregateType);

    expect(translated.documents.map((entry) => entry.document.name).sort()).toEqual([
      "inventory-reservation-decrement-item",
      "inventory-reservation-expire-item",
      "inventory-reservation-release-item",
      "inventory-reservation-reserve-item",
    ]);
    expect(differenceCodes(translated.report.differences)).toContain("document_name_normalized");
  });

  it("produces documents both drivers accept, including the inline driver commerce will use", () => {
    const guards = [
      { guard: "commerce.payment.matches-checkout", kind: "expression" as const, expr: "true" },
    ];
    for (const definition of [cartAggregateType, inventoryAggregateType]) {
      const translated = translateAggregateTypeDefinition(definition, { guards });
      for (const entry of translated.documents) {
        expect(validateWorkflowDocument(entry.document, { driver: "durable" }).valid).toBe(true);
        // No wait/await anywhere: the translated table is synchronous, which is what the inline driver requires.
        expect(validateWorkflowDocument(entry.document, { driver: "inline" }).valid).toBe(true);
      }
    }
  });

  it("reports every model difference it cannot erase", () => {
    const translated = translateAggregateTypeDefinition(simple);

    expect(differenceCodes(translated.report.differences)).toEqual([
      "run_per_transition",
      "rejection_is_a_run_failure",
      "context_effect_is_a_fact",
      "terminal_state_in_end_reason",
    ]);
    for (const difference of translated.report.differences) expect(difference.detail).not.toBe("");
  });

  it("translates one event on demand, and refuses an event the definition does not have", () => {
    const translated = translateAggregateTypeEvent(guarded, "cancel", { guards: [limitsGuard] });

    expect(translated.event).toBe("cancel");
    expect(translated.workflowEvent).toBe("cancel");
    expect(translated.document.trigger).toEqual({ event: "cancel" });
    expect(() =>
      translateAggregateTypeEvent(guarded, "teleport", { guards: [limitsGuard] }),
    ).toThrow(/no such event/);
  });

  it("names the naming rules it applies, so a caller can predict a document's name", () => {
    expect(workflowEventName("PAYMENT_SUCCEEDED")).toBe("payment_succeeded");
    expect(translatedDocumentName("cart", "PAYMENT_SUCCEEDED")).toBe("cart-payment-succeeded");
    expect(translatedDocumentName("inventory_reservation", "RESERVE_ITEM")).toBe(
      "inventory-reservation-reserve-item",
    );
    expect(TRANSLATED_REASON_PREFIX.final).toBe("machine-final:");
  });
});

describe("constructs the translation cannot express are refused by name", () => {
  function definition(overrides: Partial<AggregateTypeDefinition> = {}): AggregateTypeDefinition {
    return {
      name: "probe",
      initial: "a",
      states: { a: { on: { go: { target: "b" } } }, b: { final: true } },
      ...overrides,
    };
  }

  const cases: {
    name: string;
    code: AggregateTypeTranslationError["code"];
    definition: AggregateTypeDefinition;
    /** A construct the error must name. */
    construct: string;
  }[] = [
    {
      name: "entry actions the engine never executes",
      code: "unsupported_state_actions",
      definition: definition({
        states: { a: { entry: ["notify"], on: { go: { target: "b" } } }, b: { final: true } },
      }),
      construct: "a.entry",
    },
    {
      name: "exit actions",
      code: "unsupported_state_actions",
      definition: definition({
        states: { a: { exit: ["audit"], on: { go: { target: "b" } } }, b: { final: true } },
      }),
      construct: "a.exit",
    },
    {
      name: "transition actions",
      code: "unsupported_state_actions",
      definition: definition({
        states: {
          a: { on: { go: { target: "b", actions: ["charge"] } } },
          b: { final: true },
        },
      }),
      construct: "a.go.actions",
    },
    {
      name: "a transition to a state that does not exist",
      code: "unknown_transition_target",
      definition: definition({
        states: { a: { on: { go: { target: "nowhere" } } }, b: { final: true } },
      }),
      construct: "a.go -> nowhere",
    },
    {
      name: "a state name that cannot be a step id and a fact path",
      code: "invalid_state_id",
      definition: definition({
        states: { a: { on: { go: { target: "B-done" } } }, "B-done": { final: true } },
      }),
      construct: "B-done",
    },
    {
      name: "a state name with a dot (a valid path segment, not a valid id)",
      code: "invalid_state_id",
      definition: definition({
        states: { a: { on: { go: { target: "done.ok" } } }, "done.ok": { final: true } },
      }),
      construct: "done.ok",
    },
    {
      name: "an initial state that is not declared",
      code: "unknown_initial_state",
      definition: definition({ initial: "nowhere" }),
      construct: "nowhere",
    },
    {
      name: "a guard with no declared equivalence",
      code: "unsupported_guard",
      definition: definition({
        states: {
          a: { on: { go: { target: "b", guard: { type: "probe.guard" } } } },
          b: { final: true },
        },
      }),
      construct: "a.go.guard: probe.guard",
    },
    {
      name: "a definition with no transition at all",
      code: "no_transitions",
      definition: definition({ states: { a: { final: true } } }),
      construct: "probe",
    },
    {
      name: "an event name the grammar's event rule refuses",
      code: "unsupported_event_name",
      definition: definition({ states: { a: { on: { A: { target: "b" } } }, b: { final: true } } }),
      construct: "A → a",
    },
    {
      name: "two events that collapse into one workflow event",
      code: "event_name_collision",
      definition: definition({
        states: { a: { on: { Foo: { target: "b" }, foo: { target: "b" } } }, b: { final: true } },
      }),
      construct: "foo ← Foo, foo",
    },
    {
      name: "an aggregate/event pair whose document name is too long for the grammar",
      code: "invalid_document_name",
      definition: definition({
        name: "a-really-long-aggregate-type-name-that-leaves-no-room-for-an-event-in-the-document-name",
      }),
      construct:
        "a-really-long-aggregate-type-name-that-leaves-no-room-for-an-event-in-the-document-name-go",
    },
  ];

  for (const testCase of cases) {
    it(`refuses ${testCase.name}`, () => {
      const error = errorFrom(() => translateAggregateTypeDefinition(testCase.definition));

      expect(error.code).toBe(testCase.code);
      expect(error.constructs.join("; ")).toContain(testCase.construct);
      // The message carries the construct too: a code alone would not tell an operator what to edit.
      expect(error.message).toContain(testCase.construct);
    });
  }

  it("refuses a guard whose declared equivalence is empty or duplicated", () => {
    const duplicated = errorFrom(() =>
      translateAggregateTypeDefinition(
        definition({
          states: {
            a: { on: { go: { target: "b", guard: { type: "probe.guard" } } } },
            b: { final: true },
          },
        }),
        {
          guards: [
            { guard: "probe.guard", kind: "expression", expr: "true" },
            { guard: "probe.guard", kind: "expression", expr: "false" },
          ],
        },
      ),
    );
    expect(duplicated.code).toBe("invalid_guard_equivalence");
    expect(duplicated.constructs).toContain("probe.guard");

    const empty = errorFrom(() =>
      translateAggregateTypeDefinition(
        definition({
          states: {
            a: { on: { go: { target: "b", guard: { type: "probe.guard" } } } },
            b: { final: true },
          },
        }),
        { guards: [{ guard: "probe.guard", kind: "condition", condition: {} }] },
      ),
    );
    expect(empty.code).toBe("invalid_guard_equivalence");
  });

  it("refuses a switch wider than the grammar allows, naming the event", () => {
    const states: AggregateTypeDefinition["states"] = {};
    for (let index = 0; index < 20; index += 1) {
      states[`s${index}`] = { on: { sweep: { target: "sdone" } } };
    }
    states.sdone = { final: true };
    const error = errorFrom(() =>
      translateAggregateTypeDefinition({ name: "wide", initial: "s0", states }),
    );

    expect(error.code).toBe("limit_exceeded");
    expect(error.constructs).toContain("sweep");
  });

  it("refuses a state flagged final that declares outgoing transitions", () => {
    // XState reaches a `type: "final"` state with `status: "done"` and then ignores every event on it (verified against
    // xstate v5), so the declared transition is dead config the engine can never take. A document would take it.
    const error = errorFrom(() =>
      translateAggregateTypeDefinition(
        definition({
          states: {
            a: { on: { go: { target: "done" } } },
            done: { final: true, on: { back: { target: "a" } } },
          },
        }),
      ),
    );

    expect(error.code).toBe("final_state_with_outgoing_transitions");
    expect(error.constructs).toContain("done (final)");
  });

  it("refuses two events that slug to one document name", () => {
    // `a-b` and `a_b` both become `probe-a-b`: the name is the document's identity in the definitions table, so one
    // would overwrite the other.
    const error = errorFrom(() =>
      translateAggregateTypeDefinition(
        definition({
          states: {
            a: { on: { "a-b": { target: "c" }, a_b: { target: "c" } } },
            c: { final: true },
          },
        }),
      ),
    );

    expect(error.code).toBe("document_name_collision");
    expect(error.constructs.join("; ")).toContain("probe-a-b");
    expect(error.constructs.join("; ")).toContain("a-b");
  });

  it("refuses a guard equivalence the grammar or the expression parser rejects, naming the guard", () => {
    const guardedAggregateType = definition({
      states: {
        a: { on: { go: { target: "b", guard: { type: "probe.guard" } } } },
        b: { final: true },
      },
    });

    const badExpression = errorFrom(() =>
      translateAggregateTypeDefinition(guardedAggregateType, {
        guards: [{ guard: "probe.guard", kind: "expression", expr: "($broken := " }],
      }),
    );
    expect(badExpression.code).toBe("invalid_guard_equivalence");
    expect(badExpression.constructs).toContain("probe.guard");
    expect(badExpression.message).toContain("does not parse");

    const nonDeterministic = errorFrom(() =>
      translateAggregateTypeDefinition(guardedAggregateType, {
        guards: [{ guard: "probe.guard", kind: "expression", expr: "$now() > 0" }],
      }),
    );
    expect(nonDeterministic.code).toBe("invalid_guard_equivalence");

    // A condition is judged by the published grammar (not by a mirror of it): an unknown operator and a non-path key
    // are both refusals of the guard, before any document exists.
    const badCondition = errorFrom(() =>
      translateAggregateTypeDefinition(guardedAggregateType, {
        guards: [
          {
            guard: "probe.guard",
            kind: "condition",
            condition: { "guard_a.limit": { roughly: 10 } } as never,
          },
        ],
      }),
    );
    expect(badCondition.code).toBe("invalid_guard_equivalence");
    expect(badCondition.constructs).toContain("probe.guard");
    // The message names the offending path inside the declared condition, not a later step in a built document.
    expect(badCondition.message).toContain("when.guard_a.limit");

    const badPath = errorFrom(() =>
      translateAggregateTypeDefinition(guardedAggregateType, {
        guards: [
          { guard: "probe.guard", kind: "condition", condition: { "Not A Path": 1 } as never },
        ],
      }),
    );
    expect(badPath.code).toBe("invalid_guard_equivalence");
  });

  it("refuses a condition written in a transform's scope, because a switch can never match it", () => {
    // `input.state` is a legal fact path and the document would carry it verbatim (parity green) — but a switch's scope
    // is `{ ...input, ...facts }`, where the state is the top-level `state`. That is round 3's P0 one level down, so the
    // alias is a named refusal instead of a condition that silently never holds.
    const guardedAggregateType = definition({
      states: {
        a: { on: { go: { target: "b", guard: { type: "probe.guard" } } } },
        b: { final: true },
      },
    });

    const misplacedConditions: TranslatedCondition[] = [
      { "input.state": "a" },
      { "facts.guard_a.limit": 10 },
      { "input.context.paid": true },
    ];
    for (const condition of misplacedConditions) {
      const error = errorFrom(() =>
        translateAggregateTypeDefinition(guardedAggregateType, {
          guards: [{ guard: "probe.guard", kind: "condition", condition }],
        }),
      );
      expect(error.code).toBe("invalid_guard_equivalence");
      expect(error.constructs.join("; ")).toContain("probe.guard");
      expect(error.message).toContain("top-level");
    }

    // The correct spelling of the same intent is accepted (and `context.amount` / `guard_a.limit` are the same scope
    // the execution test proves).
    const accepted = translateAggregateTypeDefinition(guardedAggregateType, {
      guards: [
        {
          guard: "probe.guard",
          kind: "condition",
          condition: { state: "a", "context.amount": { gte: 1 } },
        },
      ],
    });
    expect(accepted.documents).toHaveLength(1);
  });

  it("orders by codepoint, not by the host's collation", () => {
    // `localeCompare` orders "a" before "Z" under some collations and after it under others; the documents' order and
    // therefore their fingerprints must not depend on the aggregate that ran the translation.
    expect(compareCodepoints("Z", "a")).toBeLessThan(0);
    expect(compareCodepoints("a", "Z")).toBeGreaterThan(0);
    expect(compareCodepoints("same", "same")).toBe(0);

    const translated = translateAggregateTypeDefinition({
      name: "collate",
      initial: "start",
      states: {
        start: { on: { Zulu: { target: "done" }, alpha: { target: "done" } } },
        done: { final: true },
      },
    });

    // Codepoint order of the aggregate events: "Zulu" (Z = 0x5A) before "alpha" (a = 0x61).
    expect(translated.report.events.map((entry) => entry.aggregate)).toEqual(["Zulu", "alpha"]);
    expect(translated.documents.map((entry) => entry.event)).toEqual(["Zulu", "alpha"]);
  });

  it("never returns a partial result: one unexpressible construct fails the whole definition", () => {
    const translated = translateAggregateTypeDefinition(simple);
    expect(translated.documents).toHaveLength(1);

    expect(() =>
      translateAggregateTypeDefinition({
        name: "mixed",
        initial: "a",
        states: {
          a: { on: { go: { target: "b" } } },
          // The second state is the problem; the first one alone would have translated.
          b: { entry: ["notify"], on: { back: { target: "a" } } },
        },
      }),
    ).toThrow(AggregateTypeTranslationError);
  });
});

function differenceCodes(
  differences: readonly { code: TranslationDifferenceCode }[],
): TranslationDifferenceCode[] {
  return differences.map((difference) => difference.code);
}
