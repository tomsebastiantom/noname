import type { CommerceStaticContribution } from "@noname/verticals/commerce";
import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ContractError,
  DomainError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createMachineEngine } from "./engine";
import { MachineEvents } from "./events";
import { registerGuard } from "./guard-registry";
import { createMachineDomain, type MachineDomainDeps } from "./index";
import type {
  MachineDefinition,
  MachineInstanceDTO,
  MachineStorage,
  TransitionRecord,
  TransitionResult,
} from "./ports";
import { type ComputedTransition, createXStateTransitionComputer } from "./transition-computer";
import {
  type TransitionComputer,
  type TransitionInput,
  transitionOccurrenceKey,
} from "./transition-port";

/**
 * The engine split (RFC-WORKFLOW-006 §7 step 5) proven from both sides, and the **port the cutover's document computer
 * needs** (round 2, P1-1/P1-5/small-3).
 *
 * The split is only real if each half can be driven without the other:
 *
 * - **the orchestrator** must own the rejection log, the CAS commit + transition row, the publish and relay marker, the
 *   post-commit projection hook and replay **whatever computes the transition** — so it is driven here with a fake computer.
 *   Its own responsibilities around the port are asserted too: it awaits an async computer, hands it the occurrence
 *   identity, distinguishes a rejection from a failure, and contract-checks the shape of the answer.
 * - **the computer** must compute from a definition and a snapshot alone — no storage, no bus — so it is tested with no
 *   storage object in scope.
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

type FakeOutcome = ComputedTransition | ((input: TransitionInput) => ComputedTransition);

/**
 * A computer with no XState in it at all: it answers from a table (or a supplied outcome), so the orchestrator is being
 * driven by *something that is not the engine* — which is the property the split exists to create.
 */
function fakeComputer(
  table: Record<string, string>,
  options: { outcome?: FakeOutcome; async?: boolean } = {},
): TransitionComputer & {
  startCalls: Array<{ orgId: string; machineName: string; context: Record<string, unknown> }>;
  computeCalls: TransitionInput[];
} {
  const startCalls: Array<{
    orgId: string;
    machineName: string;
    context: Record<string, unknown>;
  }> = [];
  const computeCalls: TransitionInput[] = [];
  const answer = (input: TransitionInput): ComputedTransition => {
    if (typeof options.outcome === "function") return options.outcome(input);
    if (options.outcome) return options.outcome;
    const key = `${input.currentState}:${input.event}`;
    const target = table[key];
    if (!target) {
      return {
        status: "rejected",
        fromState: input.currentState,
        reason: `Event ${input.event} was rejected in state ${input.currentState}`,
        cause: "unhandled",
      };
    }
    return {
      status: "transitioned",
      fromState: input.currentState,
      toState: target,
      context: { ...input.params },
    };
  };
  return {
    startCalls,
    computeCalls,
    start({ orgId, machineName, context }) {
      startCalls.push({ orgId, machineName, context });
      return { state: "fake-initial", context: { enteredBy: "fake-computer" } };
    },
    compute(input) {
      computeCalls.push(input);
      const outcome = answer(input);
      // The async arm is the cutover's shape: a document executes through the workflow runner.
      return options.async ? Promise.resolve(outcome) : outcome;
    },
  };
}

const definition: MachineDefinition = {
  name: "split-probe",
  initial: "a",
  states: { a: { on: { go: { target: "b" } } }, b: { final: true } },
};

/** A definition whose declared states a fake computer can legitimately move between. */
const fakeStateDefinition: MachineDefinition = {
  name: "split-probe",
  initial: "fake-initial",
  states: {
    "fake-initial": { on: { jump: { target: "landed" } } },
    landed: { final: true },
  },
};

const published: Array<{ event: string; payload: unknown }> = [];

// Subscribed once per process; the collectors filter by the orgId each test uses so a subscription cannot leak
// an assertion into a sibling case.
for (const event of [
  MachineEvents.TRANSITION,
  MachineEvents.TRANSITION_REJECTED,
  MachineEvents.STARTED,
]) {
  eventBus.subscribe(event, async (payload) => {
    published.push({ event, payload });
  });
}

function publishedFor(orgId: string) {
  return published.filter((entry) => (entry.payload as { orgId?: string }).orgId === orgId);
}

describe("transition orchestrator, driven by a fake computer", () => {
  it("starts an instance from the computer's snapshot, handing it the tenant and the definition", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({});
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-start", fakeStateDefinition.name, {
      seed: 1,
    });

    expect(computer.startCalls).toEqual([
      { orgId: "org-orchestrator-start", machineName: "split-probe", context: { seed: 1 } },
    ]);
    expect(started.currentState).toBe("fake-initial");
    expect(started.context).toEqual({ enteredBy: "fake-computer" });
    expect(started.definitionVersion).toBe(1);
  });

  it("awaits an async computer (the cutover's shape) and commits what it returns", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" }, { async: true });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-async", fakeStateDefinition.name, {});
    const saved = await engine.transition("org-orchestrator-async", started.id, "jump");

    expect(saved.currentState).toBe("landed");
    expect(saved.revision).toBe(2);
    expect(storage.committed).toHaveLength(1);
  });

  it("hands the computer the instance identity and the occurrence key (P1-5)", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-occurrence", fakeStateDefinition.name, {});
    await engine.transition("org-orchestrator-occurrence", started.id, "jump", {
      where: "elsewhere",
    });

    expect(computer.computeCalls).toHaveLength(1);
    expect(computer.computeCalls[0]).toMatchObject({
      orgId: "org-orchestrator-occurrence",
      instanceId: started.id,
      expectedRevision: 1,
      currentState: "fake-initial",
      event: "jump",
      params: { where: "elsewhere" },
      occurrenceKey: transitionOccurrenceKey(started.id, 1),
    });
    // The key is the transition log's natural key, so two occurrences cannot collide and one occurrence cannot be
    // mistaken for the next (the cutover's run claims this key before it runs effects).
    expect(transitionOccurrenceKey(started.id, 1)).toBe(`${started.id}:1`);
    expect(transitionOccurrenceKey(started.id, 2)).not.toBe(transitionOccurrenceKey(started.id, 1));
  });

  it("commits, publishes with the new revision and marks it delivered", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-commit", fakeStateDefinition.name, {});
    const saved = await engine.transition("org-orchestrator-commit", started.id, "jump", {
      where: "elsewhere",
    });

    expect(saved.currentState).toBe("landed");
    expect(saved.revision).toBe(2);
    expect(storage.committed).toEqual([
      {
        event: "jump",
        result: { success: true, fromState: "fake-initial", toState: "landed" },
      },
    ]);
    await vi.waitFor(() => {
      expect(storage.marked).toEqual([{ instanceId: started.id, revision: 2 }]);
    });
    const transitions = publishedFor("org-orchestrator-commit").filter(
      (entry) => entry.event === MachineEvents.TRANSITION,
    );
    expect(transitions).toHaveLength(1);
    expect(transitions[0]?.payload).toMatchObject({
      orgId: "org-orchestrator-commit",
      event: "jump",
      fromState: "fake-initial",
      toState: "landed",
      params: { where: "elsewhere" },
      revision: 2,
    });
  });

  it("logs a refusal, publishes it and throws — when the computer rejects the event", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({});
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-reject", fakeStateDefinition.name, {});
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
    const events = publishedFor("org-orchestrator-reject");
    expect(
      events.filter((entry) => entry.event === MachineEvents.TRANSITION_REJECTED),
    ).toHaveLength(1);
    // The rejection is never marked delivered: the relay only publishes successful rows.
    expect(storage.marked).toEqual([]);
  });

  it("treats a computer **failure** as a failure, not as a rejection: it is logged, never published as one", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer(
      {},
      {
        outcome: {
          status: "failed",
          fromState: "fake-initial",
          error: "run 41 failed at step notify: provider unavailable",
        },
      },
    );
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-failed", fakeStateDefinition.name, {});
    const attempt = engine.transition("org-orchestrator-failed", started.id, "jump");

    await expect(attempt).rejects.toBeInstanceOf(DomainError);
    await expect(attempt).rejects.toMatchObject({ code: "TRANSITION_COMPUTATION_FAILED" });
    // Recorded, so the attempt is visible and replayable, but nothing moved.
    expect(storage.committed).toEqual([]);
    expect(storage.logged).toEqual([
      {
        event: "jump",
        result: {
          success: false,
          fromState: "fake-initial",
          toState: "fake-initial",
          error: "run 41 failed at step notify: provider unavailable",
        },
      },
    ]);
    // The distinction that matters: a consumer must never read a computation failure as "this transition is not allowed".
    const events = publishedFor("org-orchestrator-failed");
    expect(events.filter((entry) => entry.event === MachineEvents.TRANSITION_REJECTED)).toEqual([]);
    expect(events.filter((entry) => entry.event === MachineEvents.TRANSITION)).toEqual([]);
  });

  it("refuses a computer that claims a different starting state (shape contract)", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer(
      {},
      {
        outcome: {
          status: "transitioned",
          fromState: "somewhere-else",
          toState: "landed",
          context: {},
        },
      },
    );
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-from", fakeStateDefinition.name, {});
    const attempt = engine.transition("org-orchestrator-from", started.id, "jump");
    await expect(attempt).rejects.toBeInstanceOf(ContractError);
    // CON-03: a contract violation is a server bug, so it must not reach the caller as a 400.
    await expect(attempt).rejects.toMatchObject({ httpStatus: 500 });

    expect(storage.committed).toEqual([]);
    expect(storage.logged).toEqual([]);
  });

  it("refuses a target the definition does not declare, instead of committing an unreachable state (small-3)", async () => {
    const storage = createStorage(fakeStateDefinition);
    // The document computer's job is to parse its own `machine-state:` target; the orchestrator's is to check that the
    // target is a state the definition declares. `teleported` is not, so this is a contract violation, not a commit.
    const computer = fakeComputer({ "fake-initial:jump": "teleported" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-target", fakeStateDefinition.name, {});
    const attempt = engine.transition("org-orchestrator-target", started.id, "jump");
    await expect(attempt).rejects.toBeInstanceOf(ContractError);
    await expect(attempt).rejects.toMatchObject({ httpStatus: 500 });

    expect(storage.committed).toEqual([]);
    expect(storage.logged).toEqual([]);
    expect(await engine.getInstance("org-orchestrator-target", started.id)).toMatchObject({
      currentState: "fake-initial",
      revision: 1,
    });
  });

  it("refuses a stale revision before the computer is consulted", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    const engine = createMachineEngine(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-cas", fakeStateDefinition.name, {});
    await expect(
      engine.transition("org-orchestrator-cas", started.id, "jump", {}, 7),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(computer.computeCalls).toEqual([]);
    expect(storage.committed).toEqual([]);
  });

  it("runs the post-commit hook with the committed instance and survives its failure, then repairs by replay", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const storage = createStorage(fakeStateDefinition);
      const computer = fakeComputer({ "fake-initial:jump": "landed" });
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

      const started = await engine.start("org-orchestrator-hook", fakeStateDefinition.name, {});
      await expect(
        engine.transition("org-orchestrator-hook", started.id, "jump", { where: "elsewhere" }),
      ).resolves.toMatchObject({ currentState: "landed" });
      expect(hookCalls).toBe(1);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("post-commit hook failed");

      // Replay is orchestration: it reads the persisted row and re-runs the hook, whatever the computer is. The method is
      // optional on the port (an adapter may not implement the repair path), so narrow once instead of calling an optional.
      const replay = engine.replayPersistedTransition;
      expect(replay).toBeDefined();
      if (!replay) return;
      await expect(
        replay.call(
          engine,
          "org-orchestrator-hook",
          started.id,
          "jump",
          { where: "elsewhere" },
          "landed",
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

describe("composition wiring: the computer is substituted at the domain factory, not patched later", () => {
  it("createMachineDomain({ computer }) is the seam L30 swaps — the fake computer drives the domain's engine", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    // The real factory (routes, relay and all), so this asserts the wiring the cutover will use — not only
    // `createMachineEngine`'s option.
    const domain = createMachineDomain({
      storage,
      computer,
      commerce: { cart: { machineName: "cart" } } as unknown as CommerceStaticContribution,
      tenantSettings: { get: async () => ({}) } as unknown as MachineDomainDeps["tenantSettings"],
    });

    const started = await domain.engine.start("org-domain-wiring", fakeStateDefinition.name, {});
    expect(computer.startCalls).toHaveLength(1);

    const saved = await domain.engine.transition("org-domain-wiring", started.id, "jump");
    expect(saved.currentState).toBe("landed");
    expect(computer.computeCalls).toHaveLength(1);
    // The domain still exposes storage/relay/routes around the swapped engine.
    expect(domain.storage).toBe(storage);
    expect(domain.relay).toBeDefined();
    expect(domain.routes).toBeDefined();
  });
});

describe("the pure transition computer, with no storage in scope", () => {
  it("starts on the definition's initial state with the start context", () => {
    const computer = createXStateTransitionComputer();
    expect(
      computer.start({
        orgId: "org-1",
        machineName: definition.name,
        definition,
        context: { seed: 1 },
      }),
    ).toEqual({ state: "a", context: { seed: 1 } });
  });

  it("computes a transition, merges the params into the context, and stops its actor", () => {
    const computer = createXStateTransitionComputer();
    expect(
      computer.compute({
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition,
        currentState: "a",
        context: { seed: 1 },
        event: "go",
        params: { paid: true },
        occurrenceKey: "instance-1:1",
      }),
    ).toEqual({
      status: "transitioned",
      fromState: "a",
      toState: "b",
      context: { seed: 1, paid: true },
    });
  });

  it("reports an unhandled event as a rejection, with the engine's sentence", () => {
    const computer = createXStateTransitionComputer();
    expect(
      computer.compute({
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition,
        currentState: "a",
        context: {},
        event: "unknown",
        params: {},
        occurrenceKey: "instance-1:1",
      }),
    ).toEqual({
      status: "rejected",
      fromState: "a",
      reason: "Event unknown was rejected in state a",
      cause: "unhandled",
    });
  });

  it("treats a self-transition with no context change as a rejection — the engine's own rule", () => {
    const selfTransitioning: MachineDefinition = {
      name: "split-self",
      initial: "active",
      states: { active: { on: { touch: { target: "active" } } } },
    };
    const computer = createXStateTransitionComputer();
    expect(
      computer.compute({
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition: selfTransitioning,
        currentState: "active",
        context: {},
        event: "touch",
        params: {},
        occurrenceKey: "instance-1:1",
      }),
    ).toMatchObject({ status: "rejected" });
    // ...and with params it *did* move the context, which the engine has always treated as a transition.
    expect(
      computer.compute({
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition: selfTransitioning,
        currentState: "active",
        context: {},
        event: "touch",
        params: { touched: true },
        occurrenceKey: "instance-1:1",
      }),
    ).toMatchObject({ status: "transitioned", toState: "active" });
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
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition: guarded,
        currentState: "awaiting",
        context: {},
        event: "PAY",
        params: { amount: 1000 },
        occurrenceKey: "instance-1:1",
      }),
    ).toMatchObject({ status: "transitioned", toState: "paid" });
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
        orgId: "org-1",
        instanceId: "instance-1",
        expectedRevision: 1,
        definition: unknownGuarded,
        currentState: "awaiting",
        context: {},
        event: "PAY",
        params: {},
        occurrenceKey: "instance-1:1",
      }),
    ).toMatchObject({ status: "rejected", fromState: "awaiting" });
  });
});
