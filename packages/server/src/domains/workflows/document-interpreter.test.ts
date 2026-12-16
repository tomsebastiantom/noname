import type { StateMachineDefinition } from "@noname/contracts";
import { cartStateMachine } from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";
import type { TransitionInput } from "../runtime/transition-port";
import { compileStateMachineDefinition } from "./compile";
import { COMMERCE_GUARD_TRANSLATIONS } from "./compile-test-helpers";
import type { WorkflowDocument } from "./document";
import {
  compiledTarget,
  createDocumentInterpreter,
  NoCompiledDocumentError,
} from "./document-interpreter";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunEventRow, WorkflowRunRow, WorkflowRunStore } from "./ports";
import { advance } from "./runner";
import { createStateMachineDocumentResolver } from "./state-machine-version-map";

/**
 * RFC-WORKFLOW-006 §7 step 4 — **the document computer**, the implementation the shadow runs today and the cutover installs
 * later (L31).
 *
 * These cases are about the *seam*, not the translation (which `translate-execution.test.ts` already proves executes): what
 * the computer answers for the three outcomes, that the run carries the occurrence, that the version is **pinned**, that a
 * missing document is a named refusal rather than a quiet "no transition", and that **no effect can fire** through it.
 */

const ORG = "org-doc-computer";
const T0 = new Date("2026-12-08T12:00:00.000Z");

/** A definition row published into a memory store — the store's own lifecycle, not a hand-built row. */
async function publish(
  store: WorkflowRunStore,
  document: WorkflowDocument,
  version = 1,
  source?: WorkflowDocumentRow["source"],
): Promise<string> {
  // One workflow per (machine, event); the version row is the machine version's document.
  const existing = await store.findWorkflowByOrigin(ORG, {
    stateMachine: source?.stateMachine ?? "manual",
    event: source?.event ?? document.name,
  });
  const owner =
    existing ??
    (await store.createWorkflow({
      orgId: ORG,
      name: document.name,
      document,
      createdBy: "l30-test",
      ...(source === undefined ? {} : { source }),
    }));
  const row =
    existing || version !== 1
      ? await store.createDocument({
          orgId: ORG,
          workflowId: owner.id,
          name: document.name,
          version,
          document,
          createdBy: "l30-test",
          ...(source === undefined ? {} : { source }),
        })
      : (await store.listDocumentVersions(ORG, owner.id))[0]!;
  await store.markPublished(ORG, row.id, T0);
  return row.id;
}

function sourcesOf(
  rows: readonly { name: string; version: number; definition: StateMachineDefinition }[],
) {
  return {
    async listStateMachineVersions() {
      return {
        rows: rows.map((row) => ({ orgId: ORG, ...row })),
        truncated: false,
      };
    },
  };
}

/** The cart's documents, published, with the resolver that pins `(aggregate, version, event)`. */
async function cartComputer(options: { published?: boolean } = {}) {
  const store = createMemoryWorkflowStore();
  const translated = compileStateMachineDefinition(cartStateMachine, {
    guards: COMMERCE_GUARD_TRANSLATIONS,
  });
  if (options.published !== false) {
    for (const document of translated.documents)
      await publish(store, document.document, 1, {
        stateMachine: "cart",
        stateMachineVersion: 1,
        event: document.event,
      });
  }
  const resolver = createStateMachineDocumentResolver({
    sources: sourcesOf([{ name: "cart", version: 1, definition: cartStateMachine }]),
    workflowDocuments: store,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    ttlMs: 0,
    missRefreshMs: 0,
  });
  return {
    store,
    translated,
    resolver,
    computer: createDocumentInterpreter({ store, resolver, now: () => T0 }),
  };
}

interface InputOverrides {
  currentState?: string;
  event?: string;
  params?: Record<string, unknown>;
  context?: Record<string, unknown>;
  definition?: StateMachineDefinition;
  expectedRevision?: number;
}

function inputOf(overrides: InputOverrides = {}): TransitionInput {
  const expectedRevision = overrides.expectedRevision ?? 3;
  return {
    orgId: ORG,
    instanceId: "11111111-1111-4111-8111-111111111111",
    expectedRevision,
    definition: overrides.definition ?? cartStateMachine,
    currentState: overrides.currentState ?? "active",
    context: overrides.context ?? { ownerUserId: "user-1", total: 10 },
    event: overrides.event ?? "addToCart",
    params: overrides.params ?? { itemId: "sku-1", quantity: 2 },
    occurrenceKey: `11111111-1111-4111-8111-111111111111:${expectedRevision}`,
  };
}

async function runsOf(store: WorkflowRunStore) {
  return store.listRuns(ORG, {}, { limit: 200, position: null });
}

async function eventsOf(
  store: WorkflowRunStore,
  run: WorkflowRunRow,
): Promise<WorkflowRunEventRow[]> {
  return store.listEvents(ORG, run.id);
}

describe("the document computer executes the translated document", () => {
  it("computes every cart transition to the definition's own target, with the engine's context merge", async () => {
    const { computer } = await cartComputer();
    const rows: { state: string; event: string; target: string }[] = [];
    for (const [state, node] of Object.entries(cartStateMachine.states)) {
      for (const [event, transition] of Object.entries(node.on ?? {})) {
        rows.push({ state, event, target: transition.target });
      }
    }
    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      // Params that change the context, so a self-edge with no context change cannot be mistaken for a refusal. The
      // self-transition quirk itself has its own case below.
      const params =
        row.state === "awaiting_payment" && row.event === "PAYMENT_SUCCEEDED"
          ? { amount: 10, currency: "CAD" }
          : { marker: `${row.state}:${row.event}` };
      const context =
        row.state === "awaiting_payment"
          ? { checkoutAmount: 10, checkoutCurrency: "CAD" }
          : { total: 10 };
      const computed = await computer.compute(
        inputOf({ currentState: row.state, event: row.event, params, context }),
      );
      expect(computed, `${row.event}@${row.state}`).toMatchObject({
        status: "transitioned",
        fromState: row.state,
        toState: row.target,
      });
      if (computed.status === "transitioned") {
        // The engine's public rule: event params are context updates, and the params win.
        expect(computed.context).toEqual({ ...context, ...params });
      }
    }
  });

  it("reports a rejection as a rejection — from the document's rejection step, not from the English sentence", async () => {
    const { computer } = await cartComputer();
    const computed = await computer.compute(
      inputOf({ currentState: "paid", event: "addToCart", params: { itemId: "x" } }),
    );
    expect(computed.status).toBe("rejected");
    if (computed.status !== "rejected") return;
    // The engine's sentence, word for word (RFC-006 §D3), with the runner's step label removed.
    expect(computed.reason).toBe("Event addToCart was rejected in state paid");
    expect(computed.reason).not.toContain("transform:");
  });

  it("reports a guard refusal with the same sentence the aggregate used (the guarded edge the cutover depends on)", async () => {
    const { computer } = await cartComputer();
    // `awaiting_payment` declares PAYMENT_SUCCEEDED with the payment guard; a mismatched amount refuses it, and the refusal is
    // the aggregate type's own sentence — the assertion the deleted `cause` field used to carry is now a behaviour assertion.
    const computed = await computer.compute(
      inputOf({
        currentState: "awaiting_payment",
        event: "PAYMENT_SUCCEEDED",
        context: { checkoutAmount: 1000, checkoutCurrency: "CAD" },
        params: { amount: 2000, currency: "CAD" },
      }),
    );
    expect(computed.status).toBe("rejected");
    if (computed.status !== "rejected") return;
    expect(computed.reason).toBe("Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment");
    // No cause field any more (L31 round 2, review P2): a rejection carries the sentence the caller sees and nothing else.
    expect(computed).not.toHaveProperty("cause");
  });

  it("refuses a **draft** version: a pin resolves to a published document or to nothing (P1-4)", async () => {
    const { store, translated } = await cartComputer({ published: false });
    const document = translated.documents.find((entry) => entry.event === "addToCart");
    if (!document) throw new Error("the cart must translate addToCart");
    // Stored, but a draft: the service would refuse to start it (RFC-005 §D3), so a transition must not execute it either —
    // otherwise the shadow would "prove" documents production can never run.
    const owner = await store.createWorkflow({
      orgId: ORG,
      name: document.document.name,
      document: document.document,
      createdBy: "l30-test",
      source: { stateMachine: "cart", stateMachineVersion: 1, event: document.event },
    });
    const draft = owner.versions[0]!;
    const resolver = createStateMachineDocumentResolver({
      sources: sourcesOf([{ name: "cart", version: 1, definition: cartStateMachine }]),
      workflowDocuments: store,
      guards: COMMERCE_GUARD_TRANSLATIONS,
      ttlMs: 0,
      missRefreshMs: 0,
    });
    const computer = createDocumentInterpreter({ store, resolver, now: () => T0 });
    await expect(computer.compute(inputOf())).rejects.toBeInstanceOf(NoCompiledDocumentError);

    // And the same version becomes usable the moment it is published: one publish, no restart.
    await store.markPublished(ORG, draft.id, T0);
    resolver.invalidate(ORG);
    const computed = await computer.compute(inputOf());
    expect(computed.status).toBe("transitioned");
  });

  it("reports a failure at any other step as a failure, never as a rejection", async () => {
    // A hand-written document (not the translator's output): a transform that throws at a step that is not `rejected`.
    // This is the distinguishing read — the step's identity, never the message.
    const store = createMemoryWorkflowStore();
    const definitionId = await publish(store, {
      name: "broken-aggregate-go",
      trigger: { event: "go" },
      steps: [
        {
          id: "explode",
          kind: "transform",
          params: { expr: '$error("the upstream said no")' },
          next: "done",
        },
        { id: "done", kind: "end", params: { reason: "machine-state:done" } },
      ],
    } as unknown as WorkflowDocument);
    const computer = createDocumentInterpreter({
      store,
      resolver: {
        resolve: async () => ({
          identity: "broken-aggregate/v1/go",
          documentName: "broken-aggregate-go",
          workflowVersion: 1,
          documentId: definitionId,
        }),
        // Only `resolve` is exercised here; the start answer belongs to the real resolver
        // (`state-machine-version-map.test.ts`).
        startableVersion: async () => null,
        invalidate: () => undefined,
      },
      now: () => T0,
    });

    const computed = await computer.compute(
      inputOf({
        event: "go",
        definition: {
          name: "broken-aggregate",
          initial: "start",
          states: { start: { on: { go: { target: "done" } } }, done: { final: true } },
        },
        currentState: "start",
        params: {},
      }),
    );
    expect(computed.status).toBe("failed");
    if (computed.status !== "failed") return;
    expect(computed.error).toContain('failed at step "explode"');
    expect(computed.error).toContain("the upstream said no");
  });

  it("refuses by name when the document is not published, and sees it as soon as it is", async () => {
    const { computer, store, translated } = await cartComputer({ published: false });
    await expect(computer.compute(inputOf())).rejects.toBeInstanceOf(NoCompiledDocumentError);
    // The same computer, after the publish: no restart, no second wiring. This is what makes "publish, then shadow" a
    // sequence an operator can actually run.
    const first = translated.documents.find((entry) => entry.event === "addToCart");
    if (!first) throw new Error("the cart must translate addToCart");
    await publish(store, first.document, 1, {
      stateMachine: "cart",
      stateMachineVersion: 1,
      event: first.event,
    });
    const computed = await computer.compute(inputOf());
    expect(computed.status).toBe("transitioned");
    if (computed.status !== "transitioned") throw new Error("expected a transition");
    // The context is an aggregate JSON value, not the runner's internal fact object: a null-prototype effect made Drizzle's
    // column detection throw on the first real commit after the cutover (found in the L31 merge smoke).
    expect(Object.getPrototypeOf(computed.context)).toBe(Object.prototype);
  });

  it("pins the definition version: an instance on v2 executes v2's document, not the newest by name", async () => {
    const store = createMemoryWorkflowStore();
    const v1 = compileStateMachineDefinition(cartStateMachine, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    const v2Definition: StateMachineDefinition = {
      ...cartStateMachine,
      version: 2,
      states: {
        ...cartStateMachine.states,
        active: { on: { addToCart: { target: "awaiting_payment" } } },
      },
    };
    const v2 = compileStateMachineDefinition(v2Definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    for (const document of v1.documents)
      await publish(store, document.document, 1, {
        stateMachine: "cart",
        stateMachineVersion: 1,
        event: document.event,
      });
    // v2's documents are the same names at version 2 — the plan's `new-version` decision, made explicit here.
    for (const document of v2.documents)
      await publish(store, document.document, 2, {
        stateMachine: "cart",
        stateMachineVersion: 2,
        event: document.event,
      });
    const resolver = createStateMachineDocumentResolver({
      sources: sourcesOf([
        { name: "cart", version: 1, definition: cartStateMachine },
        { name: "cart", version: 2, definition: v2Definition },
      ]),
      workflowDocuments: store,
      guards: COMMERCE_GUARD_TRANSLATIONS,
      ttlMs: 0,
      missRefreshMs: 0,
    });
    const computer = createDocumentInterpreter({ store, resolver, now: () => T0 });

    const onV1 = await computer.compute(
      inputOf({ definition: { ...cartStateMachine, version: 1 }, params: { itemId: "a" } }),
    );
    expect(onV1).toMatchObject({ status: "transitioned", toState: "active" });
    // v2: the same event moves the cart to awaiting_payment. A name-resolving lookup would have answered v2 for v1.
    const onV2 = await computer.compute(
      inputOf({ definition: v2Definition, params: { itemId: "a" } }),
    );
    expect(onV2).toMatchObject({ status: "transitioned", toState: "awaiting_payment" });
  });

  it("starts from the definition's initial state, and runs nothing to do it", async () => {
    const { computer, store } = await cartComputer();
    const started = await computer.start({
      orgId: ORG,
      stateMachine: "cart",
      definition: cartStateMachine,
      context: { ownerUserId: "user-1" },
    });
    expect(started).toEqual({ state: "active", context: { ownerUserId: "user-1" } });
    expect(await runsOf(store)).toHaveLength(0);
  });
});

describe("the document computer's runs", () => {
  it("creates exactly one run per computation, carrying the occurrence and recording the engine as the actor", async () => {
    const { computer, store } = await cartComputer();
    const computed = await computer.compute(inputOf());
    expect(computed.status).toBe("transitioned");

    const runs = await runsOf(store);
    expect(runs).toHaveLength(1);
    const run = runs[0];
    if (!run) throw new Error("the computation must have created a run");
    const full = await store.getRun(ORG, run.id);
    if (!full) throw new Error("the run must be readable");
    expect(full.input).toMatchObject({
      state: "active",
      params: { itemId: "sku-1", quantity: 2 },
      context: { ownerUserId: "user-1", total: 10 },
      // The occurrence identity (RFC-006 §6): "which occurrence is this run" is answerable from the run itself.
      occurrenceKey: "11111111-1111-4111-8111-111111111111:3",
      aggregate: "cart",
      typeVersion: 1,
    });
    expect(full.driver).toBe("inline");
    const started = (await eventsOf(store, full)).find((event) => event.type === "run_started");
    expect(started?.payload.actor).toEqual({ kind: "engine", id: "engine" });
  });

  it("cannot fire an effect: a document with a send step fails the step instead of reaching a port", async () => {
    const store = createMemoryWorkflowStore();
    const definitionId = await publish(store, {
      name: "effectful-go",
      trigger: { event: "go" },
      steps: [
        {
          id: "notify",
          kind: "send",
          params: { channel: "email", to: "user@example.test", template: "hello" },
          next: "done",
        },
        { id: "done", kind: "end", params: { reason: "machine-state:done" } },
      ],
    } as unknown as WorkflowDocument);
    const computer = createDocumentInterpreter({
      store,
      resolver: {
        resolve: async () => ({
          identity: "effectful/v1/go",
          documentName: "effectful-go",
          workflowVersion: 1,
          documentId: definitionId,
        }),
        // Only `resolve` is exercised here; the start answer belongs to the real resolver
        // (`state-machine-version-map.test.ts`).
        startableVersion: async () => null,
        invalidate: () => undefined,
      },
      now: () => T0,
    });

    const computed = await computer.compute(
      inputOf({
        event: "go",
        definition: {
          name: "effectful",
          initial: "start",
          states: { start: { on: { go: { target: "done" } } }, done: { final: true } },
        },
        currentState: "start",
        params: {},
      }),
    );
    // No ports are wired, so the step fails — the boundary that makes a shadowed run cost writes and produce no effects.
    expect(computed.status).toBe("failed");
    if (computed.status !== "failed") return;
    expect(computed.error).toMatch(/port/i);
  });

  it("reads the target out of the translator's own reason prefixes, and nothing else", () => {
    expect(compiledTarget("machine-final:paid")).toBe("paid");
    expect(compiledTarget("machine-state:refund_pending")).toBe("refund_pending");
    expect(compiledTarget("machine-final:")).toBeNull();
    expect(compiledTarget("done")).toBeNull();
    expect(compiledTarget(null)).toBeNull();
  });
});

describe("the computer's answer agrees with the document run by hand", () => {
  it("matches running the same document through advance() directly", async () => {
    // The independent read: build the run by hand (the `translate-execution.test.ts` path) and compare, so the computer
    // cannot be "correct" only relative to itself.
    const { store, translated, computer } = await cartComputer();
    const document = translated.documents.find((entry) => entry.event === "checkout");
    if (!document) throw new Error("the cart must translate checkout");
    const row = (await store.listDocuments(ORG)).find(
      (entry) => entry.name === document.document.name,
    );
    if (!row) throw new Error("the document must be stored");
    const context = { total: 10 };
    const params = { email: "a@b.test" };
    const run = await store.createRun({
      orgId: ORG,
      definitionId: row.id,
      name: row.name,
      version: row.version,
      driver: "inline",
      currentStep: row.document.steps[0]?.id ?? null,
      input: { state: "active", context, params },
    });
    const advanced = await advance(run, row, { store, ports: {}, now: () => T0 });

    const computed = await computer.compute(
      inputOf({ event: "checkout", currentState: "active", params, context }),
    );
    expect(advanced.status).toBe("done");
    expect(computed).toMatchObject({
      status: "transitioned",
      toState: "awaiting_payment",
      context: { ...context, ...params },
    });
  });
});
