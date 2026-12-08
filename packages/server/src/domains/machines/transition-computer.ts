import { assign, createActor, createMachine } from "xstate";
import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { normalizeMachineDefinition } from "./machine-config";
import type { Guard, MachineDefinition } from "./ports";

/**
 * The **pure transition computer** — half of the engine split (RFC-WORKFLOW-006 §7 step 5, L29).
 *
 * It answers exactly one kind of question: *what does this event do to this state?* It has no storage, no
 * event bus, no clock, no log and no projection: `start` returns an initial snapshot, `compute` returns the
 * transition a machine definition specifies for one `(state, event, params, context)`. Everything the old
 * `engine.ts` did *around* that answer — the rejection log, the CAS commit and transition row, the publish
 * and relay marker, the post-commit projection pipeline, `replayPersistedTransition` — is the orchestrator's
 * (`engine.ts`), and it is exercised there with a **fake computer**, so neither half hides behind the other.
 *
 * Why this boundary and not "one file with a flag": the cutover (RFC-006 §7 step 6) deletes this module and
 * keeps the orchestrator. A boundary that named both in one function would make that deletion a rewrite of
 * the orchestrator's own gates, and the projection/relay behaviour would change while its tests still passed.
 *
 * The interface is a port, not the XState implementation: `xstateTransitionComputer` is today's only
 * implementation and the default, and a document-executing computer (the workflow runner) can be substituted
 * in the composition root without touching the orchestrator.
 */

/** What one event does to one instance: the whole output of the computer, and nothing else. */
export interface ComputedTransition {
  /** False when nothing moved — the rejection path, which the orchestrator logs and reports as a refusal. */
  changed: boolean;
  /** The state the instance was in (resolved from the persisted `currentState`). */
  fromState: string;
  /** The state the event moved it to; equal to `fromState` when `changed` is false. */
  toState: string;
  /** The context after the event's params merge (the engine's public "event params are context updates"). */
  context: Record<string, unknown>;
}

export interface TransitionComputer {
  /** The snapshot a new instance starts on: the definition's initial state, with its start context. */
  start(
    definition: MachineDefinition,
    context: Record<string, unknown>,
  ): { state: string; context: Record<string, unknown> };
  /**
   * Resolve one event against a definition and a persisted snapshot.
   *
   * Synchronous by contract: a guard that returns a promise is refused, because XState transitions cannot
   * await and a silently-dropped async guard would fail open.
   */
  compute(input: {
    definition: MachineDefinition;
    currentState: string;
    context: Record<string, unknown>;
    event: string;
    params: Record<string, unknown>;
  }): ComputedTransition;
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

/** The guard registry, read-only, for a computer that is not the XState one but evaluates the same guards. */
export function findGuard(name: string): Guard | undefined {
  return guards.get(name);
}

/**
 * Today's computer: the stored JSON contract executed as an ephemeral XState actor.
 *
 * Each call builds, resolves and stops its own actor, so nothing survives between calls — the instance row is
 * the only state, which is what makes the orchestrator's CAS the single writer.
 */
export function createXStateTransitionComputer(): TransitionComputer {
  return {
    start(definition, context) {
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
        return {
          changed: toState !== fromState || !sameContext(nextContext, context),
          fromState,
          toState,
          context: nextContext,
        };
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
): { state: string; context: Record<string, unknown> } {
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
