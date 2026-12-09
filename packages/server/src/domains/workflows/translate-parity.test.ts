import type { AggregateTypeDefinition } from "@noname/contracts";
import { commerceAggregateTypes } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { validateWorkflowDocument, type WorkflowDocument, type WorkflowStep } from "./document";
import {
  type GuardTranslation,
  type TranslatedAggregateType,
  translateAggregateTypeDefinition,
  translatedDocumentName,
} from "./translate";
import {
  aggregateTypeTable,
  compareTranslation,
  extractTranslatedTable,
  formatParityReport,
  ParityExtractionError,
  type ParityReport,
} from "./translate-parity";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * A5b (L28) — parity over every seeded aggregate, and over the shapes the seeded runtime do not have.
 *
 * The harness's job is to make "the translation means the same thing" a *checkable* claim: the table below is the
 * evidence, `assertions` is how many comparisons produced it, and a naive translation is included to prove the
 * harness fails one (a harness that only ever agrees is decoration). Round 3 added the **executed** checks — the
 * effect and guard-params expressions are evaluated, not compared as strings — and `translate-execution.test.ts` is the
 * third read (the runner itself), because a harness that only re-reads the translator's own literals agreed with
 * documents that matched nothing.
 */

const COMMERCE_GUARDS = COMMERCE_GUARD_TRANSLATIONS;

const CONDITION_GUARD: GuardTranslation = {
  guard: "payout.limits.ok",
  kind: "condition",
  condition: { "guard_waiting.limit": { gte: 10 } },
};

/* -------------------------------------------------------------------------------------------------
 * The seeded runtime
 * ---------------------------------------------------------------------------------------------- */

/** The assertion counts are pinned: a harness that silently stops comparing must fail, not pass. */
const SEEDED_EXPECTATIONS: Record<
  string,
  { assertions: number; rows: number; differences: string[]; documents: number }
> = {
  cart: {
    assertions: 158,
    rows: 8,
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
    assertions: 54,
    rows: 8,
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

describe("parity over every seeded aggregate", () => {
  it("covers exactly the runtime the seeder writes", () => {
    expect(commerceAggregateTypes.map((definition) => definition.name).sort()).toEqual([
      "cart",
      "inventory_reservation",
    ]);
  });

  for (const definition of commerceAggregateTypes) {
    const expected = SEEDED_EXPECTATIONS[definition.name];
    it(`${definition.name}: the documents mean what the definition means (${expected?.assertions} assertions)`, async () => {
      const translated = translateAggregateTypeDefinition(definition, { guards: COMMERCE_GUARDS });
      const report = await compareTranslation(definition, translated, { guards: COMMERCE_GUARDS });

      if (!report.ok) {
        // A failing parity report must be readable in the test output, not just "expected false to be true".
        throw new Error(formatParityReport([report]));
      }

      expect(report.ok).toBe(true);
      expect(report.differences).toEqual([]);
      expect(report.rows).toHaveLength(expected?.rows ?? -1);
      expect(report.rows.every((row) => row.ok)).toBe(true);
      expect(report.assertions).toBe(expected?.assertions);
      expect(translated.documents).toHaveLength(expected?.documents ?? -1);
      expect(report.declaredDifferences.map((difference) => difference.code)).toEqual(
        expected?.differences,
      );
    });
  }

  it("states the transition table and the terminal states it compared", () => {
    const cart = commerceAggregateTypes.find((definition) => definition.name === "cart");
    if (!cart) throw new Error("the cart definition must be seeded");
    const table = aggregateTypeTable(cart);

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
    // The guard's own params travel with the table, so the harness can execute the merge (cart's guard has none).
    expect(table.transitions.find((row) => row.guard !== null)?.guard?.type).toBe(
      "commerce.payment.matches-checkout",
    );
  });

  it("renders the evidence table a review reads", async () => {
    const cart = commerceAggregateTypes.find((definition) => definition.name === "cart");
    if (!cart) throw new Error("the cart definition must be seeded");
    const text = formatParityReport([
      await compareTranslation(
        cart,
        translateAggregateTypeDefinition(cart, { guards: COMMERCE_GUARDS }),
        { guards: COMMERCE_GUARDS },
      ),
    ]);

    expect(text).toContain("### cart v1 — PARITY OK (158 assertions)");
    for (const check of [
      "event_names",
      "transitions",
      "guards",
      "effects",
      "step_shape",
      "reachable_states",
      "terminal_classification",
      "rejection",
    ]) {
      expect(text).toContain(`| ${check} |`);
    }
    // The declared model differences are part of the same artifact: what survived, and what cannot be carried.
    expect(text).toContain("Declared model differences");
  });
});

/* -------------------------------------------------------------------------------------------------
 * Representative shapes the seeded runtime do not have
 * ---------------------------------------------------------------------------------------------- */

const fixtures: Record<string, AggregateTypeDefinition> = {
  /**
   * A condition-shaped guard with its own params; a self-transition; an unreachable state **with** an outgoing
   * transition (so it is a dispatch source of its own document); a reachable dead end that is not `final`.
   */
  representative: {
    name: "representative",
    initial: "idle",
    version: 3,
    states: {
      idle: {
        on: {
          run: { target: "busy", guard: { type: "payout.limits.ok", params: { limit: 25 } } },
          reset: { target: "idle" },
        },
      },
      busy: {
        on: {
          finish: { target: "done" },
          cancel: { target: "idle" },
          stall: { target: "stalled" },
        },
      },
      done: { final: true },
      stalled: {},
      orphan: { on: { wake: { target: "idle" } } },
    },
  },
  /**
   * Round 3 review probe: `z` is final and reachable **only** from the unreachable `u`. Filtering the expected final
   * set by reachability-from-initial (round 2) dropped `z` while the documents legitimately marked it final, so a
   * correct translation false-failed. Terminal classification is now compared over transition targets.
   */
  terminalFromUnreachable: {
    name: "terminal-gap",
    initial: "a",
    states: {
      a: { on: { go: { target: "b" } } },
      b: { final: true },
      u: { on: { wake: { target: "z" } } },
      z: { final: true },
    },
  },
};

const FIXTURE_GUARDS = [CONDITION_GUARD];

describe("parity over representative aggregate shapes", () => {
  it("holds for a guarded, self-transitioning aggregate with an unreachable state and a dead end", async () => {
    const definition = fixtures.representative as AggregateTypeDefinition;
    const translated = translateAggregateTypeDefinition(definition, { guards: FIXTURE_GUARDS });
    const report = await compareTranslation(definition, translated, { guards: FIXTURE_GUARDS });

    expect(report.differences).toEqual([]);
    expect(report.ok).toBe(true);
    const codes = report.declaredDifferences.map((difference) => difference.code);
    // Every difference an operator would otherwise have to discover is named here.
    expect(codes).toContain("unreachable_state_not_translated");
    expect(codes).toContain("self_transition_written_as_success");
    expect(codes).toContain("dead_end_state_not_flagged_final");
    expect(
      report.declaredDifferences.find(
        (difference) => difference.code === "unreachable_state_not_translated",
      )?.detail,
    ).toContain("orphan");
    expect(
      report.declaredDifferences.find(
        (difference) => difference.code === "dead_end_state_not_flagged_final",
      )?.detail,
    ).toContain("stalled");
  });

  it("classifies a final state that is reachable only from an unreachable one", async () => {
    const definition = fixtures.terminalFromUnreachable as AggregateTypeDefinition;
    const translated = translateAggregateTypeDefinition(definition, { guards: FIXTURE_GUARDS });
    const report = await compareTranslation(definition, translated, { guards: FIXTURE_GUARDS });

    expect(report.ok).toBe(true);
    expect(report.differences).toEqual([]);
    const terminalRow = report.rows.find((row) => row.check === "terminal_classification");
    expect(terminalRow?.actual).toBe("b, z");
    expect(terminalRow?.ok).toBe(true);
  });

  it("keeps the guard's own params in the document, merged under the event's — and fails if they are dropped", async () => {
    const definition = fixtures.representative as AggregateTypeDefinition;
    const translated = translateAggregateTypeDefinition(definition, { guards: FIXTURE_GUARDS });
    const document = translated.documents.find((entry) => entry.event === "run")?.document;
    const guardStep = document?.steps.find((step) => step.id === "guard_idle");

    expect(guardStep).toMatchObject({
      kind: "transform",
      params: { expr: '$merge([{"limit":25}, input.params])' },
    });

    // The params transform is *executed*, so a document that drops the guard's own params no longer parities.
    const dropped = mutate(document as WorkflowDocument, "guard_idle", {
      expr: "$merge([input.params])",
    });
    const report = await compareTranslation(
      definition,
      replaceDocument(translated, "run", dropped),
      { guards: FIXTURE_GUARDS },
    );
    expect(report.ok).toBe(false);
    expect(report.differences.map((difference) => difference.code)).toContain("guard_params");
    expect(formatParityReport([report])).toContain("guard.params");
  });
});

/* -------------------------------------------------------------------------------------------------
 * The executed checks: an expression is wrong if it does not compute the merge
 * ---------------------------------------------------------------------------------------------- */

describe("the effect is executed, not compared as a string", () => {
  const cart = commerceAggregateTypes.find((definition) => definition.name === "cart");

  it("catches a merge that drops the params and one that inverts the precedence", async () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const translated = translateAggregateTypeDefinition(cart, { guards: COMMERCE_GUARDS });
    const document = translated.documents.find((entry) => entry.event === "CANCEL_ORDER")?.document;
    if (!document) throw new Error("the cart must translate CANCEL_ORDER");

    const dropped = mutate(document, "effect_paid", { expr: "$merge([input.context])" });
    const droppedReport = await compareTranslation(
      cart,
      replaceDocument(translated, "CANCEL_ORDER", dropped),
      { guards: COMMERCE_GUARDS },
    );
    expect(droppedReport.ok).toBe(false);
    expect(droppedReport.differences.map((difference) => difference.code)).toContain(
      "effect_expression",
    );

    // A plausible-looking, wrong-precedence merge: the context would win over the params.
    const inverted = mutate(document, "effect_paid", {
      expr: "$merge([input.params, input.context])",
    });
    const invertedReport = await compareTranslation(
      cart,
      replaceDocument(translated, "CANCEL_ORDER", inverted),
      { guards: COMMERCE_GUARDS },
    );
    expect(invertedReport.ok).toBe(false);
    expect(invertedReport.differences.map((difference) => difference.code)).toContain(
      "effect_expression",
    );
  });
});

/* -------------------------------------------------------------------------------------------------
 * The step shape: a valid extra step was invisible in round 2
 * ---------------------------------------------------------------------------------------------- */

describe("every declared step belongs to a chain", () => {
  const cart = commerceAggregateTypes.find((definition) => definition.name === "cart");

  it("reports a step no chain reaches, even though the document still validates", async () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const translated = translateAggregateTypeDefinition(cart, { guards: COMMERCE_GUARDS });
    const document = translated.documents.find((entry) => entry.event === "CANCEL_ORDER")?.document;
    if (!document) throw new Error("the cart must translate CANCEL_ORDER");

    const withExtra: WorkflowDocument = {
      ...document,
      steps: [
        ...document.steps,
        // A perfectly valid step that no route reaches: the publish gate accepts it, and nothing would run it.
        { id: "sneaky", kind: "send", params: { trigger: "cart.recovery" } },
      ],
    };
    expect(validateWorkflowDocument(withExtra, { driver: "inline" }).valid).toBe(true);

    const report = await compareTranslation(
      cart,
      replaceDocument(translated, "CANCEL_ORDER", withExtra),
      { guards: COMMERCE_GUARDS },
    );

    expect(report.ok).toBe(false);
    expect(report.differences.map((difference) => difference.code)).toContain("step_unexpected");
    const stepRow = report.rows.find((row) => row.check === "step_shape");
    expect(stepRow?.ok).toBe(false);
    expect(stepRow?.actual).toContain("cart-cancel-order/sneaky");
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
function translateNaively(definition: AggregateTypeDefinition): TranslatedAggregateType {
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
          ...sources.map((state) => ({ when: { state }, goto: `effect_${state}` })),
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
      aggregate: definition.name,
      version: definition.version ?? 1,
      initial: definition.initial,
      states: Object.keys(definition.states).sort(),
      finalStates: [],
      events: events.map((event) => ({
        aggregate: event,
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
  const cart = commerceAggregateTypes.find((definition) => definition.name === "cart");

  it("accepts the naive documents as well-formed, then rejects their meaning", async () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const naive = translateNaively(cart);
    const report = await compareTranslation(cart, naive, { guards: COMMERCE_GUARDS });

    // 1. Every naive document is a *valid* document: the publish gate is satisfied, so a green gate proves nothing.
    for (const entry of naive.documents) {
      expect(validateWorkflowDocument(entry.document, { driver: "inline" }).valid).toBe(true);
    }

    // 2. Parity fails, and names every dropped construct — pinned exactly, so a shrinking harness fails.
    expect(report.ok).toBe(false);
    expect(report.differences).toHaveLength(20);
    const codes = report.differences.map((difference) => difference.code);
    expect(codes).toContain("guard_missing");
    expect(codes).toContain("effect_expression");
    expect(codes).toContain("rejection_step");
    expect(codes).toContain("rejection_default");
    expect(codes).toContain("final_state_missing");

    // 3. The harness compared the same eight checks; the effects row alone now contributes two mismatches per row
    //    (the merge is executed twice per transition) plus the missing-step row.
    expect(report.rows.map((row) => row.check)).toEqual([
      "event_names",
      "transitions",
      "guards",
      "effects",
      "step_shape",
      "reachable_states",
      "terminal_classification",
      "rejection",
    ]);
    expect(report.assertions).toBe(152);
    const terminalRow = report.rows.find((row) => row.check === "terminal_classification");
    expect(terminalRow).toMatchObject({ cases: 4, actual: "(none)", ok: false });

    // 4. The rows say which check failed, so the table is actionable rather than "differs".
    const failed = report.rows.filter((row) => !row.ok).map((row) => row.check);
    // The naive translation gets the *graph* right — every transition and every reachable state — and loses only the
    // semantics. A graph diff, a publish gate or a smoke run would all have passed it; that is the point.
    expect(failed).toEqual(["guards", "effects", "terminal_classification", "rejection"]);
    expect(formatParityReport([report])).toContain("PARITY FAILED");
  });

  it("rejects a translation whose target is silently wrong", async () => {
    if (!cart) throw new Error("the cart definition must be seeded");
    const translated = translateAggregateTypeDefinition(cart, { guards: COMMERCE_GUARDS });
    // A single mutated target is the most dangerous translation bug: it still validates, still parities on counts.
    const mutated: TranslatedAggregateType = {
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

    const report = await compareTranslation(cart, mutated, { guards: COMMERCE_GUARDS });

    expect(report.ok).toBe(false);
    expect(report.differences.map((difference) => difference.code)).toContain("transition_target");
    expect(formatParityReport([report])).toContain(
      "PAYMENT_SUCCEEDED at awaiting_payment: aggregate → paid",
    );
  });
});

/* -------------------------------------------------------------------------------------------------
 * Helpers for the mutation cases
 * ---------------------------------------------------------------------------------------------- */

function replaceDocument(
  translated: TranslatedAggregateType,
  event: string,
  document: WorkflowDocument,
): TranslatedAggregateType {
  return {
    ...translated,
    documents: translated.documents.map((entry) =>
      entry.event === event ? { ...entry, document } : entry,
    ),
  };
}

function mutate(
  document: WorkflowDocument,
  stepId: string,
  params: Extract<WorkflowStep, { kind: "transform" }>["params"],
): WorkflowDocument {
  return {
    ...document,
    steps: document.steps.map(
      (step): WorkflowStep =>
        step.id === stepId && step.kind === "transform" ? { ...step, params } : step,
    ),
  };
}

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

  it("throws when a dispatch case selects something other than `state`", () => {
    const wrongSelector: WorkflowDocument = {
      name: "wrong-selector",
      trigger: { event: "go" },
      steps: [
        {
          id: "dispatch",
          kind: "switch",
          params: [{ when: { "input.state": "a" }, goto: "rejected" }, { goto: "rejected" }],
        },
        { id: "rejected", kind: "transform", params: { expr: '$error("x")' } },
      ],
    };

    // The round-2 bug, as an extractor failure: the selector cannot be the scope's path.
    expect(() => extractTranslatedTable([wrongSelector])).toThrow(/must select exactly "state"/);
  });

  it("throws when two documents claim the same trigger", () => {
    const translated = translateAggregateTypeDefinition(
      fixtures.representative as AggregateTypeDefinition,
      {
        guards: FIXTURE_GUARDS,
      },
    );
    const duplicated = [...translated.documents, translated.documents[0]!].map(
      (entry) => entry.document,
    );

    expect(() => extractTranslatedTable(duplicated)).toThrow(/two documents declare the trigger/);
  });

  it("formats an empty report set as an empty string rather than throwing", () => {
    const reports: ParityReport[] = [];
    expect(formatParityReport(reports)).toBe("");
  });
});
