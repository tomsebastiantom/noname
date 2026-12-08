import type { MachineDefinition } from "@noname/contracts";
import { commerceMachineDefinitions } from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";
import { validateWorkflowDocument, type WorkflowDocument, type WorkflowStep } from "./document";
import { compileTransformExpression } from "./expressions";
import {
  type GuardTranslation,
  type TranslatedMachine,
  translatedDocumentName,
  translateMachineDefinition,
} from "./translate";
import {
  compareTranslation,
  extractTranslatedTable,
  formatParityReport,
  machineTable,
  ParityExtractionError,
  type ParityReport,
} from "./translate-parity";

/**
 * A5b (L28) — parity over every seeded machine, and over the shapes the seeded machines do not have.
 *
 * The harness's job is to make "the translation means the same thing" a *checkable* claim: the table below is the
 * evidence, `assertions` is how many comparisons produced it, and a naive translation is included to prove the
 * harness fails one (a harness that only ever agrees is decoration).
 */

/**
 * The declared equivalence for the one guard the commerce cart machine uses.
 *
 * `commerce.payment.matches-checkout` parses a checkout snapshot, normalises a currency and checks safe integers — the
 * workflow grammar has no functions, so the equivalence is declared rather than derived, and `unproven: true` says so:
 * the parity harness checks that the gate carries this declaration, not that it equals the TypeScript predicate.
 */
const CART_GUARD = "commerce.payment.matches-checkout";
const CART_GUARD_EXPR = [
  "($p := facts.guard_awaiting_payment;",
  " $c := input.context;",
  " $boolean(",
  "   ($not($exists($c.checkoutAmount)) or $c.checkoutAmount = $p.amount) and",
  "   ($not($exists($c.checkoutCurrency)) or",
  "     $uppercase($c.checkoutCurrency) = $uppercase($p.currency))",
  " ))",
].join(" ");
const COMMERCE_GUARDS: GuardTranslation[] = [
  { guard: CART_GUARD, kind: "expression", unproven: true, expr: CART_GUARD_EXPR },
];

const CONDITION_GUARD: GuardTranslation = {
  guard: "payout.limits.ok",
  kind: "condition",
  condition: { "guard_waiting.limit": { gte: 10 } },
};

/* -------------------------------------------------------------------------------------------------
 * The seeded machines
 * ---------------------------------------------------------------------------------------------- */

/** The assertion counts are pinned: a harness that silently stops comparing must fail, not pass. */
const SEEDED_EXPECTATIONS: Record<
  string,
  { assertions: number; differences: string[]; documents: number }
> = {
  cart: {
    assertions: 130,
    documents: 13,
    differences: [
      "run_per_transition",
      "rejection_is_a_run_failure",
      "context_effect_is_a_fact",
      "terminal_state_in_end_reason",
      "event_renamed",
      "self_transition_written_as_success",
      "guard_declared_not_proven",
    ],
  },
  inventory_reservation: {
    assertions: 44,
    documents: 4,
    differences: [
      "run_per_transition",
      "rejection_is_a_run_failure",
      "context_effect_is_a_fact",
      "terminal_state_in_end_reason",
      "event_renamed",
      "document_name_normalized",
      "self_transition_written_as_success",
    ],
  },
};

describe("parity over every seeded machine", () => {
  it("covers exactly the machines the seeder writes", () => {
    expect(commerceMachineDefinitions.map((definition) => definition.name).sort()).toEqual([
      "cart",
      "inventory_reservation",
    ]);
  });

  for (const definition of commerceMachineDefinitions) {
    const expected = SEEDED_EXPECTATIONS[definition.name];
    it(`${definition.name}: the documents mean what the definition means (${expected?.assertions} assertions)`, () => {
      const translated = translateMachineDefinition(definition, { guards: COMMERCE_GUARDS });
      const report = compareTranslation(definition, translated, { guards: COMMERCE_GUARDS });

      if (!report.ok) {
        // A failing parity report must be readable in the test output, not just "expected false to be true".
        throw new Error(formatParityReport([report]));
      }

      expect(report.ok).toBe(true);
      expect(report.differences).toEqual([]);
      expect(report.rows).toHaveLength(7);
      expect(report.rows.every((row) => row.ok)).toBe(true);
      expect(report.assertions).toBe(expected?.assertions);
      expect(translated.documents).toHaveLength(expected?.documents ?? -1);
      expect(report.declaredDifferences.map((difference) => difference.code)).toEqual(
        expected?.differences,
      );
    });
  }

  it("states the transition table and the terminal states it compared", () => {
    const cart = commerceMachineDefinitions.find((definition) => definition.name === "cart");
    if (!cart) throw new Error("the cart definition must be seeded");
    const table = machineTable(cart);

    expect(table.transitions).toHaveLength(13);
    expect(table.finalStates).toEqual(["cancelled", "fulfilled", "payment_failed", "refunded"]);
    expect(table.reachable).toEqual([
      "active",
      "awaiting_payment",
      "cancelled",
      "checkout_pending",
      "fulfilled",
      "paid",
      "payment_failed",
      "refund_pending",
      "refunded",
    ]);
  });

  it("renders the evidence table a review reads", () => {
    const cart = commerceMachineDefinitions.find((definition) => definition.name === "cart");
    if (!cart) throw new Error("the cart definition must be seeded");
    const text = formatParityReport([
      compareTranslation(cart, translateMachineDefinition(cart, { guards: COMMERCE_GUARDS }), {
        guards: COMMERCE_GUARDS,
      }),
    ]);

    expect(text).toContain("### cart v1 — PARITY OK (130 assertions)");
    for (const check of [
      "event_names",
      "transitions",
      "guards",
      "effects",
      "reachable_states",
      "terminal_classification",
      "rejection",
    ]) {
      expect(text).toContain(`| ${check} |`);
    }
    // The declared model differences are part of the same artifact: what survived, and what cannot be carried.
    expect(text).toContain("Declared model differences");
  });

  it("checks that the declared guard equivalence really is executable JSONata", async () => {
    const expression = compileTransformExpression(CART_GUARD_EXPR);
    const scope = (checkoutAmount: number, checkoutCurrency: string) => ({
      facts: { guard_awaiting_payment: { amount: 1000, currency: "cad" } },
      input: { context: { checkoutAmount, checkoutCurrency } },
    });

    expect(await expression.evaluate(scope(1000, "CAD"))).toBe(true);
    expect(await expression.evaluate(scope(2000, "CAD"))).toBe(false);
    expect(await expression.evaluate(scope(1000, "USD"))).toBe(false);
  });
});

/* -------------------------------------------------------------------------------------------------
 * Representative shapes the seeded machines do not have
 * ---------------------------------------------------------------------------------------------- */

const fixtures: Record<string, MachineDefinition> = {
  /** A guard whose params the engine would have merged; a dead end that is not final; a self-transition. */
  representative: {
    name: "representative",
    initial: "idle",
    version: 3,
    states: {
      idle: {
        on: {
          run: {
            target: "busy",
            guard: { type: "payout.limits.ok", params: { limit: 25 } },
          },
          reset: { target: "idle" },
        },
      },
      busy: { on: { finish: { target: "done" }, cancel: { target: "idle" } } },
      done: { final: true },
      /** Declared, never entered: the translation must report it rather than invent a document step for it. */
      orphan: { on: { wake: { target: "idle" } } },
    },
  },
};

const FIXTURE_GUARDS: GuardTranslation[] = [CONDITION_GUARD];

describe("parity over representative machine shapes", () => {
  it("holds for a guarded, self-transitioning machine with an unreachable state", () => {
    const definition = fixtures.representative as MachineDefinition;
    const translated = translateMachineDefinition(definition, { guards: FIXTURE_GUARDS });
    const report = compareTranslation(definition, translated, { guards: FIXTURE_GUARDS });

    expect(report.ok).toBe(true);
    expect(report.differences).toEqual([]);
    const codes = report.declaredDifferences.map((difference) => difference.code);
    // Every difference an operator would otherwise have to discover is named here.
    expect(codes).toContain("unreachable_state_not_translated");
    expect(codes).toContain("self_transition_written_as_success");
    expect(
      report.declaredDifferences.find(
        (difference) => difference.code === "unreachable_state_not_translated",
      )?.detail,
    ).toContain("orphan");
    expect(report.assertions).toBeGreaterThan(0);
  });

  it("keeps the guard's own params in the document, merged under the event's", () => {
    const definition = fixtures.representative as MachineDefinition;
    const translated = translateMachineDefinition(definition, { guards: FIXTURE_GUARDS });
    const document = translated.documents.find((entry) => entry.event === "run")?.document;
    const guardStep = document?.steps.find((step) => step.id === "guard_idle");

    expect(guardStep).toMatchObject({
      kind: "transform",
      params: { expr: '$merge([{"limit":25}, input.params])' },
    });
  });
});

/* -------------------------------------------------------------------------------------------------
 * The parent-failing case: the first, naive translation loses constructs
 * ---------------------------------------------------------------------------------------------- */

/**
 * "The first translation": one document per event, states as dispatch cases, transitions as edges — and the three
 * things a naive translator drops, because none of them is visible in the state graph:
 *
 * 1. the **guard** (`awaiting_payment.PAYMENT_SUCCEEDED` becomes unconditional);
 * 2. the **context effect** (the effect step returns `input.context`, so the event's params are lost);
 * 3. the **rejection** (the dispatch default settles instead of failing, so an unhandled event looks successful).
 *
 * It produces perfectly valid documents — which is the point: a publish gate cannot catch this, only parity can.
 */
function translateNaively(definition: MachineDefinition): TranslatedMachine {
  const events = [
    ...new Set(Object.values(definition.states).flatMap((state) => Object.keys(state.on ?? {}))),
  ].sort();
  const documents = events.map((event) => {
    const sources = Object.keys(definition.states)
      .filter((state) => definition.states[state]?.on?.[event])
      .sort();
    const targets = [
      ...new Set(sources.map((state) => definition.states[state]?.on?.[event]?.target ?? "")),
    ].sort();
    const steps: WorkflowStep[] = [
      {
        id: "dispatch",
        kind: "switch",
        params: [
          ...sources.map((state) => ({ when: { "input.state": state }, goto: `effect_${state}` })),
          { goto: `settle_${targets[0] ?? "none"}` },
        ],
      },
      ...sources.map((state) => ({
        id: `effect_${state}`,
        kind: "transform" as const,
        // The dropped merge: the context is passed through untouched.
        params: { expr: "input.context" },
        next: `settle_${definition.states[state]?.on?.[event]?.target ?? "none"}`,
      })),
      ...targets.map((target) => ({
        id: `settle_${target}`,
        kind: "end" as const,
        params: { reason: `machine-state:${target}` },
      })),
    ];
    const document: WorkflowDocument = {
      name: translatedDocumentName("naive", event),
      description: "the first, naive translation",
      trigger: { event: event.toLowerCase() },
      steps,
    };
    return {
      event,
      workflowEvent: event.toLowerCase(),
      identity: `${definition.name}/naive/${event}`,
      fingerprint: "",
      document,
    };
  });

  return {
    documents,
    report: {
      machine: definition.name,
      version: definition.version ?? 1,
      initial: definition.initial,
      states: Object.keys(definition.states).sort(),
      finalStates: [],
      events: events.map((event) => ({
        machine: event,
        workflow: event.toLowerCase(),
        renamed: event !== event.toLowerCase(),
      })),
      transitionCount: 0,
      guardCount: 0,
      differences: [],
    },
  };
}

describe("the harness fails the naive translation (the case the parent cannot catch)", () => {
  const cart = commerceMachineDefinitions.find((definition) => definition.name === "cart");

  it("accepts the naive documents as well-formed, then rejects their meaning", () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const naive = translateNaively(cart);
    const translated = translateMachineDefinition(cart, { guards: COMMERCE_GUARDS });
    const report = compareTranslation(cart, naive, { guards: COMMERCE_GUARDS });

    // 1. Every naive document is a *valid* document: the publish gate is satisfied, so a green gate proves nothing.
    for (const entry of naive.documents) {
      expect(validateWorkflowDocument(entry.document, { driver: "inline" }).valid).toBe(true);
    }

    // 2. Parity fails, and names every dropped construct.
    expect(report.ok).toBe(false);
    const codes = report.differences.map((difference) => difference.code);
    expect(codes).toContain("guard_missing");
    expect(codes).toContain("effect_expression");
    expect(codes).toContain("rejection_step");
    expect(codes).toContain("rejection_default");
    expect(codes).toContain("final_state_missing");
    expect(report.differences.length).toBeGreaterThanOrEqual(18);

    // 3. The harness compared the same seven checks; the count is four lower (126 vs 130) because the naive
    // translation makes *no* terminal claim at all — the empty row is the finding, not missing coverage.
    expect(report.rows.map((row) => row.check)).toEqual(
      compareTranslation(cart, translated, { guards: COMMERCE_GUARDS }).rows.map(
        (row) => row.check,
      ),
    );
    expect(report.assertions).toBe(126);
    const terminalRow = report.rows.find((row) => row.check === "terminal_classification");
    expect(terminalRow).toMatchObject({ cases: 4, actual: "(none)", ok: false });

    // 4. The rows say which check failed, so the table is actionable rather than "differs".
    const failed = report.rows.filter((row) => !row.ok).map((row) => row.check);
    // The naive translation gets the *graph* right — every transition and every reachable state — and loses only the
    // semantics. A graph diff, a publish gate or a smoke run would all have passed it; that is the point.
    expect(failed).toEqual(["guards", "effects", "terminal_classification", "rejection"]);
    expect(formatParityReport([report])).toContain("PARITY FAILED");
  });

  it("rejects a translation whose target is silently wrong", () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const translated = translateMachineDefinition(cart, { guards: COMMERCE_GUARDS });
    // A single mutated target is the most dangerous translation bug: it still validates, still parities on counts.
    const mutated: TranslatedMachine = {
      ...translated,
      documents: translated.documents.map((entry) => ({
        ...entry,
        document:
          entry.event === "PAYMENT_SUCCEEDED"
            ? {
                ...entry.document,
                steps: entry.document.steps.map((step): WorkflowStep => {
                  if (step.id !== "settle_paid" || step.kind !== "end") return step;
                  return { ...step, params: { reason: "machine-state:payment_failed" } };
                }),
              }
            : entry.document,
      })),
    };

    const report = compareTranslation(cart, mutated, { guards: COMMERCE_GUARDS });

    expect(report.ok).toBe(false);
    expect(report.differences.map((difference) => difference.code)).toContain("transition_target");
    expect(formatParityReport([report])).toContain(
      "PAYMENT_SUCCEEDED at awaiting_payment: machine → paid",
    );
  });
});

describe("the extractor refuses a document it cannot read", () => {
  it("throws rather than returning an empty table", () => {
    const unreadable: WorkflowDocument = {
      name: "not-a-translation",
      trigger: { event: "go" },
      steps: [{ id: "send_it", kind: "send", params: { trigger: "hello.world" } }],
    };

    expect(() => extractTranslatedTable([unreadable])).toThrow(ParityExtractionError);
    expect(() => extractTranslatedTable([unreadable])).toThrow(/dispatch is not a switch step/);
  });

  it("throws when two documents claim the same trigger", () => {
    const translated = translateMachineDefinition(fixtures.representative as MachineDefinition, {
      guards: FIXTURE_GUARDS,
    });
    const duplicated = [...translated.documents, translated.documents[0]!].map(
      (entry) => entry.document,
    );

    expect(() => extractTranslatedTable(duplicated)).toThrow(/two documents declare the trigger/);
  });

  it("passes a genuinely unreadable report through formatParityReport rather than throwing", () => {
    const reports: ParityReport[] = [];
    expect(formatParityReport(reports)).toBe("");
  });
});
