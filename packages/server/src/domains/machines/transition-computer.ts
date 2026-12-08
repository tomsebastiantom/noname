import { assign, createActor, createMachine } from "xstate";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { normalizeMachineDefinition } from "./machine-config";
import type { Guard, MachineDefinition } from "./ports";

/**
 * The **pure transition computer** — half of the engine split (RFC-WORKFLOW-006 §7 step 5, L29).
 *
 * It answers exactly one kind of question: *what does this event do to this state?* It has no storage, no
 * event bus, no clock, no log and no projection. Everything the old `engine.ts` did *around* that answer — the
 * rejection log, the CAS commit and transition row, the publish and relay marker, the post-commit projection pipeline,
 * `replayPersistedTransition` — is the orchestrator's (`engine.ts`), and it is exercised there with a **fake computer**,
 * so neither half hides behind the other.
 *
 * ### The port is wide enough for the document computer (round 2, P1-1)
 *
 * The first version of this port was synchronous and took only `{definition, currentState, context, event, params}`.
 * That cannot host the cutover's computer: a translated document executes through the workflow runner (`advance` /
 * `startEngineRun`), which is **async** and needs the instance identity (`orgId`, `instanceId`, `expectedRevision`) to
 * key its run and its effect idempotency. Widening it later would have meant editing the port *and* the orchestrator —
 * i.e. the orchestrator's own behaviour would change at the cutover, which is exactly what this split exists to prevent.
 * So the port states the whole contract now:
 *
 * - `start`/`compute` may return a promise;
 * - the input carries `orgId`, `instanceId`, `expectedRevision` and the derived `occurrenceKey`;
 * - the result is a three-way union, so **a failure is not a rejection** (P1-1's second half and P1-5):
 *   `transitioned` (commit it), `rejected` (the machine's own rule — log it as a refusal, publish
 *   `machine.transition.rejected`), `failed` (the computer could not decide — log the attempt, publish nothing, and
 *   surface it as a computation failure rather than telling the caller the event is not allowed).
 *
 * ### The occurrence key (P1-5)
 *
 * The document computer computes *before* the CAS commit, so a crash between "the run finished" and "the transition
 * row committed" would create a second run for the same occurrence unless the occurrence is claimed. The orchestrator
 * therefore hands the computer {@link TransitionInput.occurrenceKey} — `"<instanceId>:<expectedRevision>"`, unique per
 * instance occurrence because `(instance, revision)` is the transition row's natural key. The cutover's computer is
 * required to claim that key before executing effect steps and to include it in every step's idempotency key; that
 * obligation is recorded in RFC-006 §6 and in the L30 gate list, because it lives inside the computer (the half this
 * split replaces), not here.
 *
 * ### The interface is a port, not the XState implementation
 *
 * `xstateTransitionComputer` is today's only implementation and the default; `createMachineDomain({ computer })` is how
 * composition substitutes it. The orchestrator additionally **contract-checks** the result (`fromState` must be the
 * persisted state, `toState` must be a declared state), so a computer that invents a target fails as a contract
 * violation instead of committing it — shape checks belong to the orchestrator, parsing `machine-state:` out of a
 * document's end reason belongs to the computer.
 */

/** What starting an instance needs: the definition, its start context and the tenant (a document computer starts a run). */
export interface StartInput {
  orgId: string;
  machineName: string;
  definition: MachineDefinition;
  context: Record<string, unknown>;
}

export interface ComputedStart {
  state: string;
  context: Record<string, unknown>;
}

/** What one event does to one instance. Three outcomes, because two would conflate a refusal with a failure. */
export type ComputedTransition =
  | {
      status: "transitioned";
      /** The state the instance was in — the orchestrator checks it is the persisted one. */
      fromState: string;
      /** The state the event moved it to — the orchestrator checks it is declared by the definition. */
      toState: string;
      /** The context after the event's params merge (the engine's public "event params are context updates"). */
      context: Record<string, unknown>;
    }
  | {
      status: "rejected";
      fromState: string;
      /**
       * The sentence the engine reports. It is the computer's because only the computer saw the state it refused in; the
       * cutover's document computes the same sentence (RFC-006 §D3 requires it word for word).
       */
      reason: string;
    }
  | {
      status: "failed";
      fromState: string;
      /** Why the computer could not decide (a run failed, a step errored). Recorded on the transition row, never published. */
      error: string;
    };

export interface TransitionInput {
  orgId: string;
  instanceId: string;
  /** The revision this transition will CAS from — the second half of the occurrence identity. */
  expectedRevision: number;
  definition: MachineDefinition;
  currentState: string;
  context: Record<string, unknown>;
  event: string;
  params: Record<string, unknown>;
  /**
   * `"<instanceId>:<expectedRevision>"` — this occurrence, and the key a computer must claim before running effects
   * (P1-5). Unique because `(instance_id, revision)` is unique in the transition log.
   */
  occurrenceKey: string;
}

/**
 * The occurrence identity: one event applied to one instance at one revision.
 *
 * Exported so the computer, the tests and L30's document computer spell it once. `instanceId` is a UUID, so the key is
 * globally unique without the org prefix; the org is still passed to the computer separately because the run it creates
 * is tenant-scoped.
 */
export function transitionOccurrenceKey(instanceId: string, expectedRevision: number): string {
  return `${instanceId}:${expectedRevision}`;
}

export interface TransitionComputer {
  /** The snapshot a new instance starts on: the definition's initial state, with its start context. */
  start(input: StartInput): ComputedStart | Promise<ComputedStart>;
  /**
   * Resolve one event against a definition and a persisted snapshot.
   *
   * The XState implementation is synchronous internally; `Promise` is in the signature because the cutover's computer
   * executes a workflow run, which is async.
   */
  compute(input: TransitionInput): ComputedTransition | Promise<ComputedTransition>;
}

const guards = new Map<string, Guard>();

/**
 * A guard name may be claimed once.
 *
 * The map was last-write-wins, so two verticals defining `ownsInstance` left the second one's rule in place for every
 * machine — with no diagnostic at registration and no way to tell which ran (VER-05).
 */
export function registerGuard(name: string, guard: Guard): void {
  const existing = guards.get(name);
  // The same function registered twice is bootstrap (or a test) running twice; a *different* guard claiming the name is
  // the collision that used to silently change every machine referencing it (VER-05).
  if (existing) {
    if (existing === guard) return;
    throw new ConflictError(
      `machine guard "${name}" is already registered; refusing to overwrite it (each guard name must be unique)`,
    );
  }
  guards.set(name, guard);
}

/**
 * Today's computer: the stored JSON contract executed as an ephemeral XState actor.
 *
 * Each call builds, resolves and stops its own actor, so nothing survives between calls — the instance row is the only
 * state, which is what makes the orchestrator's CAS the single writer.
 */
export function createXStateTransitionComputer(): TransitionComputer {
  return {
    start({ definition, context }) {
      return execute(definition, context, undefined);
    },

    compute({ definition, currentState, context, event, params }) {
      const execution = startActor(definition, context, currentState);
      try {
        const fromState = execution.state;
        execution.actor.send({ type: event, params });
        const snapshot = execution.actor.getSnapshot();
        const toState = stateValue(snapshot.value);
        const nextContext = snapshot.context as Record<string, unknown>;
        // The engine's long-standing rule, stated once: "nothing moved" is a **rejection**, not a silent success. A
        // self-transition with no context change is therefore refused here, which is the behavioural difference
        // RFC-006 §D3 records against the translated document ("self_transition_written_as_success").
        if (toState === fromState && sameContext(nextContext, context)) {
          return {
            status: "rejected",
            fromState,
            reason: `Event ${event} was rejected in state ${fromState}`,
          };
        }
        return { status: "transitioned", fromState, toState, context: nextContext };
      } finally {
        execution.actor.stop();
      }
    },
  };
}

/** The default computer. Exported as a value so composition and tests name the same one. */
export const xstateTransitionComputer: TransitionComputer = createXStateTransitionComputer();

type MachineEvent = { type: string; params?: Record<string, unknown> };

type Execution = {
  actor: ReturnType<typeof createActor>;
  state: string;
  context: Record<string, unknown>;
};

function execute(
  definition: MachineDefinition,
  context: Record<string, unknown>,
  currentState: string | undefined,
): ComputedStart {
  const execution = startActor(definition, context, currentState);
  try {
    return { state: execution.state, context: execution.context };
  } finally {
    execution.actor.stop();
  }
}

function startActor(
  definition: MachineDefinition,
  context: Record<string, unknown>,
  currentState?: string,
): Execution {
  const normalized = normalizeMachineDefinition(definition);
  const machine = createMachine({
    id: normalized.id,
    initial: normalized.initial,
    context: ({ input }) => input as Record<string, unknown>,
    states: Object.fromEntries(
      Object.entries(normalized.states).map(([name, state]) => [
        name,
        {
          type: state.final ? "final" : undefined,
          on: Object.fromEntries(
            Object.entries(state.on).map(([event, transition]) => [
              event,
              {
                target: transition.target,
                guard: transition.guard
                  ? ({
                      context,
                      event: received,
                    }: {
                      context: Record<string, unknown>;
                      event: MachineEvent;
                    }) => {
                      const guard = guards.get(transition.guard!.type);
                      if (!guard) return false;
                      const result = guard({
                        instance: {
                          id: "ephemeral",
                          orgId: "ephemeral",
                          machineName: normalized.id,
                          currentState: name,
                          context,
                          createdAt: new Date(0),
                          updatedAt: new Date(0),
                        },
                        params: { ...transition.guard!.params, ...(received.params ?? {}) },
                        definition,
                      });
                      if (result instanceof Promise) {
                        throw new ValidationError(
                          "guard",
                          "Asynchronous guards are not supported by XState transitions",
                        );
                      }
                      return result.passed;
                    }
                  : undefined,
                // Existing machine definitions use event params as context updates. Keep that
                // public behavior, but express it as an XState action rather than an engine merge.
                actions: assign(
                  ({
                    context,
                    event: received,
                  }: {
                    context: Record<string, unknown>;
                    event: MachineEvent;
                  }) => ({
                    ...context,
                    ...(received.params ?? {}),
                  }),
                ),
              },
            ]),
          ),
        },
      ]),
    ),
  });
  const actor = createActor(machine, {
    input: context,
    snapshot: currentState ? machine.resolveState({ value: currentState, context }) : undefined,
  });
  actor.start();
  const snapshot = actor.getSnapshot();
  return {
    actor,
    state: stateValue(snapshot.value),
    context: snapshot.context as Record<string, unknown>,
  };
}

function stateValue(value: unknown): string {
  if (typeof value === "string") return value;
  throw new ValidationError("state", "Only flat XState states are supported");
}

function sameContext(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
