import type { MachineDefinition } from "@noname/contracts";
import { createCommerceStaticContribution } from "@noname/verticals/commerce";
import {
  cartMachineDefinition,
  inventoryMachineDefinition,
} from "@noname/verticals/commerce/machines";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createMachineEngine, type MachineEngineHooks, registerGuard } from "../machines/engine";
import { createMachineDomain } from "../machines/index";
import { createMemoryMachineStorage, seedMachineDefinitions } from "../machines/memory-storage";
import type { MachineStorage } from "../machines/ports";
import {
  compareTransition,
  createShadowRecorder,
  createTransitionShadow,
  type TransitionShadow,
} from "../machines/transition-shadow";
import { createDocumentTransitionComputer } from "./document-computer";
import { createMachineDocumentResolver, type MachineDocumentResolver } from "./machine-version-map";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunStore } from "./ports";
import { createWorkflowService } from "./service";
import {
  COMMERCE_SHADOW_SEQUENCE,
  evaluateShadowBudget,
  measureMachineShadow,
} from "./shadow-measure";
import { COMMERCE_GUARD_TRANSLATIONS } from "./translate-test-helpers";

/**
 * RFC-WORKFLOW-006 §7 step 4 — **the shadow on the live path**.
 *
 * `document-computer.test.ts` proves the document computer computes; `transition-shadow.test.ts` proves the comparison and
 * the isolation primitives. This file is the two together on the real orchestrator: every `MachineEngine.transition` runs
 * the live XState computer, and — behind the option — the document computer beside it, compared, counted, and ignored.
 *
 * The four properties the cutover is gated on, each with its own case:
 *
 * 1. **agreement** over a representative commerce sequence (the money path, including the guarded transition);
 * 2. **isolation**: a disagreeing or failing shadow cannot change the live transition's state, its commit, its hook, or its
 *    published event;
 * 3. **no effects**: the shadow creates workflow runs and nothing else — no notification, no export, no projection, and no
 *    second machine-transition row;
 * 4. **the occurrence gate**: exactly one shadow run and one transition commit per occurrence, and a stale-revision retry
 *    produces neither.
 */

const ORG = "org-shadow";
const OPERATOR = { kind: "human" as const, id: "operator-l30" };

function sourcesOf(
  rows: readonly { name: string; version: number; definition: MachineDefinition }[],
) {
  return {
    async listDefinitionVersions() {
      return { rows: rows.map((row) => ({ orgId: ORG, ...row })), truncated: false };
    },
  };
}

const commerceSources = sourcesOf([
  { name: "cart", version: 1, definition: cartMachineDefinition },
  { name: "inventory_reservation", version: 1, definition: inventoryMachineDefinition },
]);

/** Publish the seeded machines' translated documents (through RFC-005's lifecycle) and build the pinned resolver. */
async function publishedCommerce(): Promise<{
  store: WorkflowRunStore;
  resolver: MachineDocumentResolver;
  computer: ReturnType<typeof createDocumentTransitionComputer>;
}> {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: {} });
  for (const definition of [cartMachineDefinition, inventoryMachineDefinition]) {
    const { translateMachineDefinition } = await import("./translate");
    const translated = translateMachineDefinition(definition, {
      guards: COMMERCE_GUARD_TRANSLATIONS,
    });
    for (const document of translated.documents) {
      const drafted = await service.createDraft(ORG, OPERATOR, document.document);
      if (!drafted.ok)
        throw new Error(`could not author ${document.document.name}: ${drafted.error}`);
      const published = await service.publish(ORG, OPERATOR, drafted.value.id);
      if (!published.ok)
        throw new Error(`could not publish ${document.document.name}: ${published.error}`);
    }
  }
  const resolver = createMachineDocumentResolver({
    sources: commerceSources,
    workflowDefinitions: store,
    guards: COMMERCE_GUARD_TRANSLATIONS,
    ttlMs: 0,
    missRefreshMs: 0,
  });
  return { store, resolver, computer: createDocumentTransitionComputer({ store, resolver }) };
}

async function machineStorage(): Promise<MachineStorage> {
  ensureCommerceGuards();
  const storage = createMemoryMachineStorage();
  await seedMachineDefinitions(storage, ORG, [cartMachineDefinition, inventoryMachineDefinition]);
  return storage;
}

/**
 * Register the vertical's guards, once per process — production does this in `createMachineDomain` (L30 fixed that wiring:
 * see `machines/guard-registration.test.ts`), and these tests build the engine directly.
 *
 * Without them the live computer refuses every `PAYMENT_SUCCEEDED` (a guard that is not registered fails **closed**), and
 * the money path would be shadowed as a disagreement the live path caused.
 */
let guardsRegistered = false;
function ensureCommerceGuards(): void {
  if (guardsRegistered) return;
  for (const [name, guard] of Object.entries(createCommerceStaticContribution().guards)) {
    registerGuard(name, guard);
  }
  guardsRegistered = true;
}

function shadowOn(computer: ReturnType<typeof createDocumentTransitionComputer>): {
  shadow: TransitionShadow;
  recorder: ReturnType<typeof createShadowRecorder>;
} {
  const recorder = createShadowRecorder({ keep: 1000 });
  return { shadow: createTransitionShadow({ computer, recorder }), recorder };
}

describe("shadow agreement on the money path", () => {
  it("agrees with the XState computer on every transition of the representative cart sequence", async () => {
    const { computer } = await publishedCommerce();
    const { shadow, recorder } = shadowOn(computer);
    const storage = await machineStorage();
    const engine = createMachineEngine(storage, {}, { shadow });

    for (let repetition = 0; repetition < 3; repetition += 1) {
      const cart = await engine.start(ORG, "cart", {
        ownerUserId: "user-l30",
        checkoutAmount: 2500,
        checkoutCurrency: "CAD",
      });
      for (const step of COMMERCE_SHADOW_SEQUENCE) {
        const next = await engine.transition(ORG, cart.id, step.event, { ...step.params });
        expect(next.currentState).toBeTruthy();
      }
    }
    await shadow.flush();

    const counters = shadow.counters();
    expect(counters.compared).toBe(3 * COMMERCE_SHADOW_SEQUENCE.length);
    expect(counters.mismatch).toBe(0);
    expect(counters.shadowFailure).toBe(0);
    expect(counters.notAgreeing).toBe(0);
    // One observation per live transition, each carrying the occurrence it belongs to.
    expect(shadow.observations()).toHaveLength(3 * COMMERCE_SHADOW_SEQUENCE.length);
    for (const observation of shadow.observations()) {
      expect(observation.outcome).toBe("agreement");
      expect(observation.occurrenceKey).toMatch(/^[0-9a-f-]{36}:\d+$/);
      expect(observation.durationMs).toBeGreaterThanOrEqual(0);
      expect(observation.liveDurationMs).toBeGreaterThanOrEqual(0);
    }
    expect(recorder.counters().agreement).toBe(counters.agreement);
  });

  it("classifies the engine's self-transition quirk as a known difference, not a mismatch (RFC-006 §2.2 #10)", async () => {
    const { computer } = await publishedCommerce();
    const { shadow } = shadowOn(computer);
    const storage = await machineStorage();
    const engine = createMachineEngine(storage, {}, { shadow });

    const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    // `addToCart` with no params changes nothing: the engine refuses it (its long-standing rule), the document takes the
    // self-edge. Recorded as `self_transition_written_as_success` by the translator; counted here, never a mismatch.
    await expect(engine.transition(ORG, cart.id, "addToCart", {})).rejects.toThrow(
      /Event addToCart was rejected in state active/,
    );
    await shadow.flush();
    const counters = shadow.counters();
    expect(counters.mismatch).toBe(0);
    expect(counters.knownDifference).toBe(1);
    expect(counters.notAgreeing).toBe(0);
    expect(shadow.observations()[0]?.knownDifference).toBe("self_transition");

    // And the same event **with** params is a plain agreement — which is why the gate is reachable for real traffic.
    await engine.transition(ORG, cart.id, "addToCart", { itemId: "sku-1" });
    await shadow.flush();
    expect(shadow.counters().mismatch).toBe(0);
    expect(shadow.counters().agreement).toBe(1);
  });
});

describe("the shadow is isolated from the live transition", () => {
  it("a disagreeing shadow changes nothing about what the live path commits or publishes", async () => {
    const { computer } = await publishedCommerce();
    const storage = await machineStorage();
    const recorder = createShadowRecorder();
    // A shadow that computes the wrong target — the planted failure: if isolation is real, the live transition still
    // commits `awaiting_payment` and nothing about the request changes.
    const wrong = {
      start: computer.start.bind(computer),
      compute: async (input: Parameters<typeof computer.compute>[0]) => {
        const computed = await computer.compute(input);
        return computed.status === "transitioned"
          ? { ...computed, toState: "cancelled" }
          : computed;
      },
    };
    const shadow = createTransitionShadow({ computer: wrong, recorder });
    const hook = vi.fn(async () => undefined);
    const publish = vi.spyOn(eventBus, "publish");
    try {
      const engine = createMachineEngine(storage, { onTransitionComplete: hook }, { shadow });
      const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
      const moved = await engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
      expect(moved.currentState).toBe("awaiting_payment");
      expect(moved.revision).toBe(2);

      await shadow.flush();
      expect(shadow.counters().mismatch).toBe(1);
      expect(shadow.observations()[0]?.mismatches).toEqual(["state"]);
      expect(shadow.observations()[0]?.liveStatus).toBe("transitioned");
      // The projection ran once — for the live transition, not for the shadow's idea of it.
      expect(hook).toHaveBeenCalledTimes(1);
      // Exactly one `machine.transition` was published: the shadow's answer was never published.
      const published = publish.mock.calls.filter(([name]) => name === "machine.transition");
      expect(published).toHaveLength(1);
      // And the machine store has exactly one transition row for this instance.
      expect(
        (await storage.listTransitions(cart.id)).filter((record) => record.success),
      ).toHaveLength(1);
    } finally {
      publish.mockRestore();
    }
  });

  it("a shadow that fails is counted and never reaches the caller", async () => {
    const { computer } = await publishedCommerce();
    const storage = await machineStorage();
    const recorder = createShadowRecorder();
    const exploding = {
      start: computer.start.bind(computer),
      compute: async () => {
        throw new Error("the document runner exploded");
      },
    };
    const shadow = createTransitionShadow({ computer: exploding, recorder });
    const engine = createMachineEngine(storage, {}, { shadow });

    const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    const moved = await engine.transition(ORG, cart.id, "claim", {
      ownerUserId: "user-l30",
      guest: false,
    });
    expect(moved.currentState).toBe("active");

    await shadow.flush();
    const counters = shadow.counters();
    expect(counters.shadowFailure).toBe(1);
    expect(counters.notAgreeing).toBe(1);
    expect(shadow.observations()[0]?.failure?.kind).toBe("error");
    expect(shadow.observations()[0]?.failure?.message).toContain("exploded");
  });

  it("is off by default: without the option the engine behaves exactly as before", async () => {
    const storage = await machineStorage();
    const engine = createMachineEngine(storage);
    const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    const moved = await engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    expect(moved.currentState).toBe("awaiting_payment");
    expect(moved.revision).toBe(2);
  });

  it("is forwarded by `createMachineDomain({ shadow })` — the composition seam, not a test-only path", async () => {
    const { computer } = await publishedCommerce();
    const { shadow } = shadowOn(computer);
    const storage = await machineStorage();
    const domain = createMachineDomain({
      storage,
      shadow,
      commerce: { cart: { machineName: "cart" } } as never,
      // `guards: {}` because this file already registered the contribution's guards for `createMachineEngine`; the
      // registry refuses a second, *different* function under a claimed name (VER-05), and a fresh contribution builds
      // fresh closures. The domain's own guard wiring has its own test (`machines/guard-registration.test.ts`).
      guards: {},
      tenantSettings: { get: async () => ({}) } as never,
    });
    const cart = await domain.engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    await domain.engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await shadow.flush();
    expect(shadow.counters().compared).toBe(1);
    expect(shadow.counters().mismatch).toBe(0);
  });
});

describe("the shadow fires no effects", () => {
  it("creates workflow runs and nothing else: no hook, no extra transition row, no notification port", async () => {
    const { store, computer } = await publishedCommerce();
    const storage = await machineStorage();
    const recorder = createShadowRecorder();
    const shadow = createTransitionShadow({ computer, recorder });
    const hook = vi.fn(async () => undefined);
    const hooks: MachineEngineHooks = { onTransitionComplete: hook };
    const engine = createMachineEngine(storage, hooks, { shadow });

    const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    const before = (await store.listRuns(ORG, { limit: 100, offset: 0 })).total;
    for (const step of [
      { event: "checkout", params: { email: "a@b.test" } },
      { event: "PAYMENT_SUCCEEDED", params: { amount: 2500, currency: "CAD" } },
    ]) {
      await engine.transition(ORG, cart.id, step.event, step.params);
    }
    await shadow.flush();

    // Two live transitions: two runs written by the shadow, two commits, two hook calls.
    const afterRuns = (await store.listRuns(ORG, { limit: 100, offset: 0 })).total;
    expect(afterRuns - before).toBe(2);
    expect(hook).toHaveBeenCalledTimes(2);
    expect(
      (await storage.listTransitions(cart.id)).filter((record) => record.success),
    ).toHaveLength(2);

    // Every shadow run is a completed run of a translated document — the only writes the shadow makes.
    for (const run of (await store.listRuns(ORG, { limit: 100, offset: 0 })).runs) {
      expect(["done", "failed"]).toContain(run.status);
      expect(run.name.startsWith("cart-")).toBe(true);
    }
  });
});

describe("the occurrence gate under the shadow", () => {
  it("one shadow run and one transition commit per occurrence, and a stale retry produces neither", async () => {
    const { store, computer } = await publishedCommerce();
    const storage = await machineStorage();
    const { shadow } = shadowOn(computer);
    const engine = createMachineEngine(storage, {}, { shadow });

    const cart = await engine.start(ORG, "cart", { ownerUserId: "user-l30" });
    const beforeRuns = (await store.listRuns(ORG, { limit: 100, offset: 0 })).total;
    const moved = await engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" });
    await shadow.flush();

    // Exactly one commit and exactly one run for this occurrence.
    const commits = (await storage.listTransitions(cart.id)).filter((record) => record.success);
    expect(commits).toHaveLength(1);
    expect((await store.listRuns(ORG, { limit: 100, offset: 0 })).total - beforeRuns).toBe(1);
    const observation = shadow.observations()[0];
    expect(observation?.occurrenceKey).toBe(`${cart.id}:1`);

    // A duplicate delivery of the same occurrence: the CAS refuses it **before** the computer runs, so the shadow never
    // sees it and no second run exists.
    await expect(
      engine.transition(ORG, cart.id, "checkout", { email: "a@b.test" }, moved.revision - 1),
    ).rejects.toThrow(/revision is stale/i);
    await shadow.flush();
    expect((await store.listRuns(ORG, { limit: 100, offset: 0 })).total - beforeRuns).toBe(1);
    expect(shadow.observations()).toHaveLength(1);
    expect(
      (await storage.listTransitions(cart.id)).filter((record) => record.success),
    ).toHaveLength(1);
  });
});

describe("the measurement harness over the same path", () => {
  it("reports p95 latency, write amplification and zero mismatches", async () => {
    const { store, resolver } = await publishedCommerce();
    const storage = await machineStorage();
    const summary = await measureMachineShadow({
      orgId: ORG,
      store,
      resolver,
      createEngine: (shadow) => createMachineEngine(storage, {}, { shadow }),
      repetitions: 5,
      // The **latency** ceiling is deliberately loose here. This test runs inside the whole suite, in parallel with dozens
      // of files; wall-clock latency under that load is not a measurement, and a strict ceiling here would be a flaky gate
      // (a flake is a defect). The ceiling is gated by `pnpm --dir packages/server measure:machine-shadow` on a quiet
      // process, and `evaluateShadowBudget` is exercised directly below.
      budget: { maxMismatches: 0, p95LatencyMs: 1_000, maxWritesPerTransition: 16 },
    });

    expect(summary.transitions).toBe(5 * COMMERCE_SHADOW_SEQUENCE.length);
    expect(summary.observations).toBe(summary.transitions);
    expect(summary.counters.mismatch).toBe(0);
    expect(summary.counters.shadowFailure).toBe(0);
    expect(summary.shadowRuns).toBe(summary.transitions);
    expect(summary.distinctOccurrences).toBe(summary.transitions);
    expect(summary.gates.ok).toBe(true);
    expect(summary.writes.perTransition).toBeGreaterThan(0);
    expect(summary.writes.perTransition).toBeLessThanOrEqual(summary.budget.maxWritesPerTransition);
    // The numbers are reported whether or not they fit a ceiling: a summary without them is a claim.
    expect(summary.shadowLatencyMs.p95).toBeGreaterThan(0);
    expect(summary.liveLatencyMs.p95).toBeGreaterThan(0);
  });

  it("judges each gate independently, so a failure says which one", () => {
    const base = {
      transitions: 10,
      shadowRuns: 10,
      distinctOccurrences: 10,
      counters: {
        compared: 10,
        agreement: 10,
        knownDifference: 0,
        mismatch: 0,
        shadowFailure: 0,
        dropped: 0,
        notAgreeing: 0,
      },
      shadowLatencyMs: { p50: 5, p95: 9, max: 12 },
      writes: { perTransition: 14.8 },
      budget: { maxMismatches: 0, p95LatencyMs: 25, maxWritesPerTransition: 16 },
    };
    expect(evaluateShadowBudget(base).gates.ok).toBe(true);

    const mismatch = evaluateShadowBudget({
      ...base,
      counters: { ...base.counters, mismatch: 1, notAgreeing: 1 },
    });
    expect(mismatch.gates).toMatchObject({ mismatchesZero: false, ok: false });
    expect(mismatch.problems.join("\n")).toContain("1 transition(s) did not agree");

    const slow = evaluateShadowBudget({
      ...base,
      shadowLatencyMs: { p50: 30, p95: 40, max: 50 },
    });
    expect(slow.gates.latencyWithinCeiling).toBe(false);
    expect(slow.problems.join("\n")).toContain("p95 40 ms exceeds the ceiling of 25 ms");

    const expensive = evaluateShadowBudget({ ...base, writes: { perTransition: 20 } });
    expect(expensive.gates.writesWithinBudget).toBe(false);

    const duplicated = evaluateShadowBudget({ ...base, shadowRuns: 11, distinctOccurrences: 9 });
    expect(duplicated.gates.occurrenceOnePerTransition).toBe(false);
    expect(duplicated.problems.join("\n")).toContain(
      "11 shadow run(s) and 9 distinct occurrence(s)",
    );
  });
});

describe("the comparator, as a value", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const before = { state: "active", context: { total: 1 } };
  const moved = {
    status: "transitioned" as const,
    fromState: "active",
    toState: "paid",
    context: { total: 2 },
  };

  it("agrees when both moved the same way, whatever the key order", () => {
    expect(compareTransition(moved, { ...moved, context: { total: 2 } }, before)).toEqual({
      verdict: "agreement",
      classes: [],
    });
    // Key order is not a disagreement: the two computers build their objects independently.
    expect(
      compareTransition(
        { ...moved, context: { a: 1, b: 2 } },
        { ...moved, context: { b: 2, a: 1 } },
        before,
      ).verdict,
    ).toBe("agreement");
  });

  it("classes a different target as `state` and a different merge as `context`", () => {
    expect(compareTransition(moved, { ...moved, toState: "cancelled" }, before).classes).toEqual([
      "state",
    ]);
    expect(compareTransition(moved, { ...moved, context: { total: 3 } }, before).classes).toEqual([
      "context",
    ]);
  });

  it("classes one side moving and the other refusing as `rejection`", () => {
    expect(
      compareTransition({ status: "rejected", fromState: "active", reason: "no" }, moved, before),
    ).toEqual({ verdict: "mismatch", classes: ["rejection"] });
    // Both refusing is agreement: the class is what the caller branches on, not the sentence's author.
    expect(
      compareTransition(
        { status: "rejected", fromState: "active", reason: "a" },
        { status: "rejected", fromState: "active", reason: "b" },
        before,
      ).verdict,
    ).toBe("agreement");
  });

  it("only calls the engine's self-transition quirk a known difference when the context really did not change", () => {
    expect(
      compareTransition(
        { status: "rejected", fromState: "active", reason: "no" },
        { status: "transitioned", fromState: "active", toState: "active", context: { total: 1 } },
        before,
      ),
    ).toEqual({ verdict: "known_difference", classes: [], knownDifference: "self_transition" });
    // The same self-edge with a changed context is NOT the quirk: the engine would have committed that, so a rejection on
    // one side and a transition on the other is a real disagreement.
    expect(
      compareTransition(
        { status: "rejected", fromState: "active", reason: "no" },
        { status: "transitioned", fromState: "active", toState: "active", context: { total: 9 } },
        before,
      ).classes,
    ).toEqual(["rejection"]);
  });
});
