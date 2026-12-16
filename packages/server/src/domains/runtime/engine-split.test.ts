import { describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ContractError,
  DomainError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { eventBus } from "../../kernel/runtime/event-bus";
import { createStateMachineRuntime } from "./engine";
import { RuntimeEvents } from "./events";
import { createRuntimeDomain, type RuntimeDomainDeps } from "./index";
import type {
  StateMachineDefinition,
  StateMachineInstanceDTO,
  StateMachineStorage,
  TransitionRecord,
  TransitionResult,
} from "./ports";
import {
  type TransitionComputer,
  type TransitionInput,
  transitionOccurrenceKey,
} from "./transition-port";

/**
 * The engine split (RFC-WORKFLOW-006 §7 step 5) proven from the orchestrator's side against the **port production's
 * document computer implements** (round 2, P1-1/P1-5/small-3).
 *
 * The split is only real if the orchestrator owns its half whatever computes the transition — so it is driven here with a
 * fake computer. Its own responsibilities around the port are asserted too: it awaits an async computer, hands it the
 * occurrence identity, distinguishes a rejection from a failure, and contract-checks the shape of the answer.
 *
 * The computer itself is no longer tested here: the only implementation is the document computer
 * (`domains/workflows/document-computer.ts`), gated by `document-computer.test.ts` and by the money path over the real HTTP
 * routes (`cutover-money-path.test.ts`).
 */

function createStorage(definition: StateMachineDefinition): StateMachineStorage & {
  committed: Array<{ event: string; result: TransitionResult }>;
  logged: Array<{ event: string; result: TransitionResult }>;
  marked: Array<{ instanceId: string; revision: number }>;
} {
  const instances = new Map<string, StateMachineInstanceDTO>();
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
    async listDefinitions(_orgId, page) {
      return page.position ? [] : [definition];
    },
    async createInstance(orgId, stateMachine, initialState, context, typeVersion) {
      const instance: StateMachineInstanceDTO = {
        id: `instance-${++nextId}`,
        orgId,
        stateMachine,
        currentState: initialState,
        context,
        revision: 1,
        typeVersion,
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
        throw new ConflictError("StateMachine instance revision is stale");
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
    async listInstancePage() {
      return [];
    },
    async searchInstances() {
      return [];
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
  startCalls: Array<{ orgId: string; stateMachine: string; context: Record<string, unknown> }>;
  computeCalls: TransitionInput[];
} {
  const startCalls: Array<{
    orgId: string;
    stateMachine: string;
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
    start({ orgId, stateMachine, context }) {
      startCalls.push({ orgId, stateMachine, context });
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

/** A definition whose declared states a fake computer can legitimately move between. */
const fakeStateDefinition: StateMachineDefinition = {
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
  RuntimeEvents.TRANSITION,
  RuntimeEvents.TRANSITION_REJECTED,
  RuntimeEvents.STARTED,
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
    const engine = createStateMachineRuntime(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-start", fakeStateDefinition.name, {
      seed: 1,
    });

    expect(computer.startCalls).toEqual([
      { orgId: "org-orchestrator-start", stateMachine: "split-probe", context: { seed: 1 } },
    ]);
    expect(started.currentState).toBe("fake-initial");
    expect(started.context).toEqual({ enteredBy: "fake-computer" });
    expect(started.typeVersion).toBe(1);
  });

  it("awaits an async computer (the cutover's shape) and commits what it returns", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" }, { async: true });
    const engine = createStateMachineRuntime(storage, {}, { computer });

    const started = await engine.start("org-orchestrator-async", fakeStateDefinition.name, {});
    const saved = await engine.transition("org-orchestrator-async", started.id, "jump");

    expect(saved.currentState).toBe("landed");
    expect(saved.revision).toBe(2);
    expect(storage.committed).toHaveLength(1);
  });

  it("hands the computer the instance identity and the occurrence key (P1-5)", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
      (entry) => entry.event === RuntimeEvents.TRANSITION,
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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
      events.filter((entry) => entry.event === RuntimeEvents.TRANSITION_REJECTED),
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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
    expect(events.filter((entry) => entry.event === RuntimeEvents.TRANSITION_REJECTED)).toEqual([]);
    expect(events.filter((entry) => entry.event === RuntimeEvents.TRANSITION)).toEqual([]);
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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
    const engine = createStateMachineRuntime(storage, {}, { computer });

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
      const engine = createStateMachineRuntime(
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
  it("createRuntimeDomain({ computer }) is the seam L30 swaps — the fake computer drives the domain's engine", async () => {
    const storage = createStorage(fakeStateDefinition);
    const computer = fakeComputer({ "fake-initial:jump": "landed" });
    // The real factory (routes, relay and all), so this asserts the wiring the cutover will use — not only
    // `createStateMachineRuntime`'s option.
    const domain = createRuntimeDomain({
      storage,
      computer,
      // The start pin is required on the domain since round 3 (review P2-5): a fake here, the map in composition.
      startPin: { versionFor: async () => 1 },
      cartStateMachineType: "cart",
      tenantSettings: { get: async () => ({}) } as unknown as RuntimeDomainDeps["tenantSettings"],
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
