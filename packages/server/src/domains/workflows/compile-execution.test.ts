import type { StateMachineDefinition } from "@noname/contracts";
import { commerceStateMachines } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import { type CompiledWorkflowDocument, compileStateMachineDefinition } from "./compile";
import {
  COMMERCE_GUARD_TRANSLATIONS,
  COMMERCE_TRANSITION_INPUT,
  workflowDefinitionRow,
} from "./compile-test-helpers";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunEventRow, WorkflowRunRow } from "./ports";
import { advance } from "./runner";

/**
 * RFC-WORKFLOW-006 — **the execution acceptance test** (round 3, P0).
 *
 * Rounds 1–2 shipped a translator whose documents were valid, deterministic and parity-clean and whose dispatch
 * selector **matched nothing**: the emitted `when: { "input.state": S }` is resolved against the switch scope
 * `{ ...input, ...facts }`, where the path is top-level (`state`), so every run fell through to the rejection step. A
 * validator cannot see that — `validateWorkflowDocument` checks shape, and the parity harness re-read the translator's
 * own literal. The missing read was **execution**: definition → expected outcome, `advance()` → actual outcome.
 *
 * This file is that read, over every document of every seeded stateMachine:
 *
 * 1. run each document through the real runner with a state it handles, and assert `done`, the terminal reason
 *    (`machine-final:` / `machine-state:` + the definition's own target) and the merged effect fact;
 * 2. run it with a state that does **not** handle the event, and assert the run fails with the engine's own sentence
 *    (which also pins `messageOf`: JSONata's `$error` throws a plain object, so the error used to read
 *    `transform: [object Object]`);
 * 3. run the guarded transition both ways through its real declaration, so the guard chain
 *    (`guard_` → `check_` → `gate_`) is proven to execute and to fail closed.
 *
 * A document that passes parity but not this file is not translated; the RFC's §0 claim is gated on it.
 */

const ORG = "org-1";
const T0 = new Date("2026-12-08T12:00:00.000Z");

interface Execution {
  run: WorkflowRunRow;
  events: WorkflowRunEventRow[];
}

/** Run one translated document through the real inline path, exactly as a caller would. */
async function execute(
  translated: CompiledWorkflowDocument,
  input: Record<string, unknown>,
): Promise<Execution> {
  const store = createMemoryWorkflowStore();
  const definition = workflowDefinitionRow(translated.document);
  const run = await store.createRun({
    orgId: ORG,
    definitionId: definition.id,
    name: definition.name,
    version: definition.version,
    driver: "inline",
    currentStep: translated.document.steps[0]?.id ?? null,
    input,
  });
  // No ports: a translated document only transforms and switches, so a run that needs I/O is itself a finding.
  const advanced = await advance(run, definition, { store, ports: {}, now: () => T0 });
  const events = await store.listEvents(ORG, advanced.id);
  return { run: advanced, events };
}

/** The state a document's dispatch selects for a given event, read from the document itself. */
function dispatchStates(translated: CompiledWorkflowDocument): string[] {
  const dispatch = translated.document.steps[0];
  if (dispatch?.kind !== "switch") {
    throw new Error(`"${translated.document.name}" does not start with a dispatch switch`);
  }
  const states: string[] = [];
  for (const entry of dispatch.params) {
    const when = entry.when as Record<string, unknown> | undefined;
    const state = when?.state;
    if (typeof state === "string") states.push(state);
  }
  return states;
}

interface AggregateRow {
  state: string;
  event: string;
  target: string;
  final: boolean;
}

/** The definition's own transition table — the expectation side, read without the translator. */
function aggregateTypeRows(definition: StateMachineDefinition): AggregateRow[] {
  const rows: AggregateRow[] = [];
  for (const [state, node] of Object.entries(definition.states)) {
    for (const [event, transition] of Object.entries(node.on ?? {})) {
      rows.push({
        state,
        event,
        target: transition.target,
        final: definition.states[transition.target]?.final === true,
      });
    }
  }
  return rows;
}

function finishedReason(events: readonly WorkflowRunEventRow[]): string | null {
  const finished = events.find((event) => event.type === "finished");
  const reason = finished?.payload.reason;
  return typeof reason === "string" ? reason : null;
}

describe("translated documents execute (the read rounds 1–2 were missing)", () => {
  for (const definition of commerceStateMachines) {
    it(`${definition.name}: every document runs to the definition's own target`, async () => {
      const translated = compileStateMachineDefinition(definition, {
        guards: COMMERCE_GUARD_TRANSLATIONS,
      });
      const rows = aggregateTypeRows(definition);
      const executed: string[] = [];

      for (const document of translated.documents) {
        const sources = dispatchStates(document);
        expect(sources.length).toBeGreaterThan(0);
        for (const state of sources) {
          const row = rows.find(
            (candidate) => candidate.state === state && candidate.event === document.event,
          );
          if (!row) throw new Error(`no definition row for ${document.event} at ${state}`);

          const { run, events } = await execute(document, {
            state,
            ...COMMERCE_TRANSITION_INPUT,
          });

          // 1. The run completes in one advance (no parking: the inline driver's shape).
          expect(run.error).toBeNull();
          expect(run.status).toBe("done");

          // 2. The terminal classification and the target come from the definition, not from the run.
          expect(finishedReason(events)).toBe(
            `${row.final ? "machine-final:" : "machine-state:"}${row.target}`,
          );

          // 3. The effect is the engine's merge, recorded as the document's fact.
          expect(run.facts[`effect_${state}`]).toEqual({
            ...COMMERCE_TRANSITION_INPUT.context,
            ...COMMERCE_TRANSITION_INPUT.params,
          });

          executed.push(`${document.event}@${state}`);
        }
      }

      // Every transition row of the definition was executed at least once: the loop above is the whole table.
      expect(executed.sort()).toEqual(rows.map((row) => `${row.event}@${row.state}`).sort());
    });

    it(`${definition.name}: an unhandled state fails the run with the engine's sentence`, async () => {
      const translated = compileStateMachineDefinition(definition, {
        guards: COMMERCE_GUARD_TRANSLATIONS,
      });
      const rows = aggregateTypeRows(definition);
      const unhandled = translated.documents.find((document) => {
        const sources = dispatchStates(document);
        return Object.keys(definition.states).some((state) => !sources.includes(state));
      });
      if (!unhandled) throw new Error("every seeded event is handled by every state");

      const sourceStates = dispatchStates(unhandled);
      const absent = Object.keys(definition.states).find((state) => !sourceStates.includes(state));
      if (!absent) throw new Error("no unhandled state to exercise");

      const { run } = await execute(unhandled, {
        state: absent,
        ...COMMERCE_TRANSITION_INPUT,
      });

      expect(run.status).toBe("failed");
      // The engine's message, from the document: what an operator reads instead of `transform: [object Object]`.
      expect(run.error).toContain(`Event ${unhandled.event} was rejected in state ${absent}`);
      expect(run.error).not.toContain("[object Object]");
      // The instance would be unchanged: no effect fact was written.
      expect(run.facts[`effect_${absent}`]).toBeUndefined();
      expect(rows.length).toBeGreaterThan(0);
    });
  }

  it("cart: the guarded transition passes on a matching payment and fails closed otherwise", async () => {
    const cart = commerceStateMachines.find((definition) => definition.name === "cart");
    if (!cart) throw new Error("the cart definition must be seeded");
    const translated = compileStateMachineDefinition(cart, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const document = translated.documents.find((entry) => entry.event === "PAYMENT_SUCCEEDED");
    if (!document) throw new Error("the cart must translate PAYMENT_SUCCEEDED");

    const paid = await execute(document, {
      state: "awaiting_payment",
      context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
      params: { amount: 1000, currency: "cad" },
    });
    expect(paid.run.status).toBe("done");
    expect(finishedReason(paid.events)).toBe("machine-state:paid");

    const wrongAmount = await execute(document, {
      state: "awaiting_payment",
      context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
      params: { amount: 2000, currency: "CAD" },
    });
    expect(wrongAmount.run.status).toBe("failed");
    expect(wrongAmount.run.error).toContain(
      "Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment",
    );

    const wrongCurrency = await execute(document, {
      state: "awaiting_payment",
      context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
      params: { amount: 1000, currency: "USD" },
    });
    expect(wrongCurrency.run.status).toBe("failed");

    // The guard chain really ran: the params transform and the evaluation both left facts behind.
    expect(paid.run.facts.guard_awaiting_payment).toEqual({ amount: 1000, currency: "cad" });
    expect(paid.run.facts.check_awaiting_payment).toBe(true);
    expect(wrongAmount.run.facts.check_awaiting_payment).toBe(false);
  });

  /**
   * Round 4: the **condition** kind had no execution coverage, and a condition written in the wrong scope
   * (`{ "input.state": … }`) is valid grammar, saturates parity (the document carries the declaration verbatim) and can
   * never match — the round-3 P0 one level down. This case proves the condition branch is *evaluated in the switch's
   * scope*: `state`, `context.*` and `params.*` are top-level there, and the gate really opens and closes.
   */
  it("a condition-shaped guard is evaluated in the switch's scope, and gates the run", async () => {
    const stateMachine: StateMachineDefinition = {
      name: "condition-guard",
      initial: "idle",
      states: {
        idle: {
          on: {
            approve: {
              target: "approved",
              // `{limit: 10}` are the guard's own params, materialised as the `guard_idle` fact by the chain.
              guard: { type: "payout.limits.ok", params: { limit: 10 } },
            },
          },
        },
        approved: { final: true },
      },
    };
    // Scope: `{ ...input, ...facts }` → `context.amount` (from input) and `guard_idle.limit` (a fact).
    const guards = [
      {
        guard: "payout.limits.ok",
        kind: "condition" as const,
        condition: { "context.amount": { gte: 10 }, "guard_idle.limit": { gte: 10 } },
      },
    ];
    const translated = compileStateMachineDefinition(stateMachine, { guards });
    const document = translated.documents[0];
    if (!document) throw new Error("the aggregate must translate its one event");

    const passing = await execute(document, {
      state: "idle",
      context: { amount: 20 },
      params: { note: "ok" },
    });
    expect(passing.run.status).toBe("done");
    expect(finishedReason(passing.events)).toBe("machine-final:approved");
    // The guard's params are materialised *and* the condition read them alongside the input's context.
    expect(passing.run.facts.guard_idle).toEqual({ limit: 10, note: "ok" });

    const failing = await execute(document, {
      state: "idle",
      context: { amount: 5 },
      params: {},
    });
    expect(failing.run.status).toBe("failed");
    expect(failing.run.error).toContain("Event approve was rejected in state idle");
  });
});
