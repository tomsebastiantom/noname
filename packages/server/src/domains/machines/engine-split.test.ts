import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createMachineEngine } from "./engine";
import { MachineEvents } from "./events";
import type {
  MachineDefinition,
  MachineInstanceDTO,
  MachineStorage,
  TransitionRecord,
  TransitionResult,
} from "./ports";
import {
  createXStateTransitionComputer,
  registerGuard,
  type ComputedTransition,
  type TransitionComputer,
} from "./transition-computer";

/**
 * The engine split (RFC-WORKFLOW-006 §7 step 5) proven from both sides.
 *
 * The split is only real if each half can be driven without the other:
 *
 * - **the orchestrator** must own the rejection log, the CAS commit + transition row, the publish and relay
 *   marker, the post-commit projection hook and replay **whatever computes the transition** — so it is driven
 *   here with a fake computer that returns targets the definition does not even contain. If any of those
 *   behaviours were still inside the computer, this file would see them appear here instead.
 * - **the computer** must compute from a definition and a snapshot alone — no storage, no bus — so it is
 *   tested with no storage object in scope at all.
 *
 * `engine.test.ts` remains the behaviour lock for the XState path as a whole; this file is the seam.
 */

function createStorage(definition: MachineDefinition): MachineStorage & {
  committed: Array<{ event: string; result: TransitionResult }>;
  logged: Array<{ event: string; result: TransitionResult }>;
  marked: Array<{ instanceId: string; revision: number }>;
} {
  const instances = new Map<string, MachineInstanceDTO>();
  const transitions: TransitionRecord[] = [];
  const committed: Array<{ event: string; result: TransitionResult }> = [];
  const logged: Array<{ event: string; result: TransitionResult }> = [];
  const marked: Array<{ instanceId: string; revision: number }> = [];
  let nextId = 0;
  return {
    committed,
    logged,
    marked,
    async findDefinition(_orgId, name, version) {
      if (name !== definition.name) return null;
      if (version !== undefined && version !== (definition.version ?? 1)) return null;
      return definition;
    },
    async saveDefinition() {
      return definition;
    },
    async listDefinitions() {
      return [definition];
    },
    async createInstance(orgId, machineName, initialState, context, definitionVersion) {
      const instance: MachineInstanceDTO = {
        id: `instance-${++nextId}`,
        orgId,
        machineName,
        currentState: initialState,
        context,
        revision: 1,
        definitionVersion,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      instances.set(instance.id, instance);
      return instance;
    },
    async findInstance(_orgId, id) {
      return instances.get(id) ?? null;
    },
    async commitTransition(instance, expectedRevision, event, result, params) {
      const current = instances.get(instance.id);
      if ((current?.revision ?? 1) !== expectedRevision) {
        throw new ConflictError("Machine instance revision is stale");
      }
      committed.push({ event, result });
      const saved = { ...instance, revision: expectedRevision + 1 };
      instances.set(instance.id, saved);
      transitions.push({
        id: `transition-${transitions.length + 1}`,
        instanceId: instance.id,
        event,
        fromState: result.fromState,
        toState: result.toState,
        params,
        guardResult: {},
        success: true,
        createdAt: new Date(),
      });
      return saved;
    },
    async listInstances() {
      return [...instances.values()];
    },
    async logTransition(instanceId, event, result, params) {
      logged.push({ event, result });
      transitions.push({
        id: `transition-${transitions.length + 1}`,
        instanceId,
        event,
        fromState: result.fromState,
        toState: result.toState,
        params,
        guardResult: {},
        success: result.success,
        error: result.error,
        createdAt: new Date(),
      });
    },
    async listTransitions() {
      return transitions;
    },
    async markTransitionPublished(instanceId, revision) {
      marked.push({ instanceId, revision });
    },
    async listUnpublishedTransitions() {
      return [];
    },
  };
}

/**
 * A computer with no XState in it at all. It answers from a table, so the orchestrator is being driven by
 * *something that is not the engine* — which is the property the split exists to create.
 */
function fakeComputer(table: Record<string, string>): TransitionComputer & {
  startCalls: Array<{ definition: string; context: Record<string, unknown> }>;
  computeCalls: Array<{ currentState: string; event: string; params: Record<string, unknown> }>;
} {
  const startCalls: Array<{ definition: string; context: Record<string, unknown> }> = [];
  const computeCalls: Array<{
    currentState: string;
    event: string;
    params: Record<string, unknown>;
  }> = [];
  return {
    startCalls,
    computeCalls,
    start(definition, context) {
      startCalls.push({ definition: definition.name, context });
      return { state: "fake-initial", context: { enteredBy: "fake-computer" } };
    },
    compute({ currentState, event, params }): ComputedTransition {
      computeCalls.push({ currentState, event, params });
      const key = `${currentState}:${event}`;
      const target = table[key];
      if (!target) {
        return { changed: false, fromState: currentState, toState: currentState, context: {} };
      }
      return { changed: true, fromState: currentState, toState: target, context: { ...params } };
    },
  };
}

const definition: MachineDefinition = {
  name: "split-probe",
  initial: "a",
  states: { a: { on: { go: { target: "b" } } }, b: { final: true } },
};

const published: Array<{ event: string; payload: unknown }> = [];

beforeEach(() => {
  published.length = 0;
});

// Subscribed once per process; the collectors filter by the orgId each test uses so a subscription cannot leak
// an assertion into a sibling case.
for (const event of [MachineEvents.TRANSITION, MachineEvents.TRANSITION_REJECTED, MachineEvents.STARTED]) {
  eventBus.subscribe(event, async (payload) => {
    published.push({ event, payload });
  });
}

function transitionEvents(orgId: string) {
  return published.filter(
    (entry) =>
      entry.event === MachineEvents.TRANSITION &&
      (entry.payload as { orgId: string }).orgId === orgId,
  );
}

describe("transition orchestrator, driven by a fake computer", () => {
  it("starts an instance from the computer's snapshot, not from the definition", async () => {
    const storage = createStorage(definition);
    const computer = fakeComputer({});
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-start", definition.name, { seed: 1 });

    expect(computer.startCalls).toEqual([
      { definition: definition.name, context: { seed: 1 } },
    ]);
    expect(started.currentState).toBe("fake-initial");
    expect(started.context).toEqual({ enteredBy: "fake-computer" });
    expect(started.definitionVersion).toBe(1);
  });

  it("commits, publishes with the new revision and marks it delivered — for a target the definition does not have", async () => {
    const storage = createStorage(definition);
    // `teleported` exists nowhere in `definition`: if the orchestrator were still computing, this would be
    // rejected instead of committed.
    const computer = fakeComputer({ "fake-initial:jump": "teleported" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-commit", definition.name, {});
    const saved = await engine.transition(
      "org-orchestrator-commit",
      started.id,
      "jump",
      { where: "elsewhere" },
    );

    expect(saved.currentState).toBe("teleported");
    expect(saved.revision).toBe(2);
    expect(storage.committed).toEqual([
      {
        event: "jump",
        result: { success: true, fromState: "fake-initial", toState: "teleported" },
      },
    ]);
    await vi.waitFor(() => {
      expect(storage.marked).toEqual([{ instanceId: started.id, revision: 2 }]);
    });
    expect(transitionEvents("org-orchestrator-commit")).toHaveLength(1);
    expect(transitionEvents("org-orchestrator-commit")[0]?.payload).toMatchObject({
      orgId: "org-orchestrator-commit",
      event: "jump",
      fromState: "fake-initial",
      toState: "teleported",
      params: { where: "elsewhere" },
      revision: 2,
    });
  });

  it("logs a refusal, publishes it and throws — when the computer says nothing moved", async () => {
    const storage = createStorage(definition);
    const computer = fakeComputer({});
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-reject", definition.name, {});
    await expect(
      engine.transition("org-orchestrator-reject", started.id, "nope"),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(storage.committed).toEqual([]);
    expect(storage.logged).toEqual([
      {
        event: "nope",
        result: {
          success: false,
          fromState: "fake-initial",
          toState: "fake-initial",
          error: "Event nope was rejected in state fake-initial",
        },
      },
    ]);
    expect(published.filter((entry) => entry.event === MachineEvents.TRANSITION_REJECTED))
      .toHaveLength(1);
    // The rejection is never marked delivered: the relay only publishes successful rows.
    expect(storage.marked).toEqual([]);
  });

  it("refuses a stale revision before the computer is consulted", async () => {
    const storage = createStorage(definition);
    const computer = fakeComputer({ "fake-initial:jump": "teleported" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-cas", definition.name, {});
    await expect(
      engine.transition("org-orchestrator-cas", started.id, "jump", {}, 7),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(computer.computeCalls).toEqual([]);
    expect(storage.committed).toEqual([]);
  });

  it("runs the post-commit hook with the committed instance and survives its failure, then repairs by replay", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const storage = createStorage(definition);
      const computer = fakeComputer({ "fake-initial:jump": "teleported" });
      let hookCalls = 0;
      const engine = createMachineEngine(
        storage,
        {
          async onTransitionComplete() {
            hookCalls += 1;
            if (hookCalls === 1) throw new Error("projection unavailable");
          },
        },
        { computer },
      );

      const started = await engine.start("org-orchestrator-hook", definition.name, {});
      await expect(
        engine.transition("org-orchestrator-hook", started.id, "jump", { where: "elsewhere" }),
      ).resolves.toMatchObject({ currentState: "teleported" });
      expect(hookCalls).toBe(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("post-commit hook failed");

      // Replay is orchestration: it reads the persisted row and re-runs the hook, whatever the computer is.
      await expect(
        engine.replayPersistedTransition(
          "org-orchestrator-hook",
          started.id,
          "jump",
          { where: "elsewhere" },
          "teleported",
          "fake-initial",
        ),
      ).resolves.toBe(true);
      expect(hookCalls).toBe(2);
      expect(computer.computeCalls).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("the pure transition computer, with no storage in scope", () => {
  it("starts on the definition's initial state with the start context", () => {
    const computer = createXStateTransitionComputer();
    expect(computer.start(definition, { seed: 1 })).toEqual({
      state: "a",
      context: { seed: 1 },
    });
  });

  it("computes a transition, merges the params into the context, and stops its actor", () => {
    const computer = createXStateTransitionComputer();
    expect(
      computer.compute({
        definition,
        currentState: "a",
        context: { seed: 1 },
        event: "go",
        params: { paid: true },
      }),
    ).toEqual({
      changed: true,
      fromState: "a",
      toState: "b",
      context: { seed: 1, paid: true },
    });
  });

  it("reports an unhandled event as unchanged rather than throwing", () => {
    const computer = createXStateTransitionComputer();
    expect(
      computer.compute({
        definition,
        currentState: "a",
        context: {},
        event: "unknown",
        params: {},
      }),
    ).toEqual({ changed: false, fromState: "a", toState: "a", context: {} });
  });

  it("evaluates guards against the registered registry, merging the guard's own params under the event's", () => {
    const seen: Record<string, unknown>[] = [];
    registerGuard("split-probe-guard", ({ params }) => {
      seen.push(params);
      return { passed: params.amount === 1000, name: "split-probe-guard" };
    });
    const guarded: MachineDefinition = {
      name: "split-guarded",
      initial: "awaiting",
      states: {
        awaiting: {
          on: {
            PAY: { target: "paid", guard: { type: "split-probe-guard", params: { amount: 1 } } },
          },
        },
        paid: { final: true },
      },
    };
    const computer = createXStateTransitionComputer();

    expect(
      computer.compute({
        definition: guarded,
        currentState: "awaiting",
        context: {},
        event: "PAY",
        params: { amount: 1000 },
      }),
    ).toMatchObject({ changed: true, toState: "paid" });
    // The event's params win, exactly as the engine merged them before the split.
    expect(seen[0]).toEqual({ amount: 1000 });
  });

  it("fails closed when a definition names a guard nothing registered", () => {
    const unknownGuarded: MachineDefinition = {
      name: "split-unregistered",
      initial: "awaiting",
      states: {
        awaiting: {
          on: { PAY: { target: "paid", guard: { type: "split-not-registered" } } },
        },
        paid: { final: true },
      },
    };
    const computer = createXStateTransitionComputer();
    // Fail closed, never fail open: the transition does not happen. (This is also what an asynchronous guard
    // does — XState reports the guard's ValidationError on the actor and leaves the state alone; that
    // behaviour is the engine's, not the split's, and `engine.test.ts` keeps the original lock on it.)
    expect(
      computer.compute({
        definition: unknownGuarded,
        currentState: "awaiting",
        context: {},
        event: "PAY",
        params: {},
      }),
    ).toMatchObject({ changed: false, fromState: "awaiting", toState: "awaiting" });
  });
});
