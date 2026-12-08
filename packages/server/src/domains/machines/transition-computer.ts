import { assign, createActor, createMachine } from "xstate";
import { ValidationError } from "../../kernel/errors/domain-error";
import { registeredGuard } from "./guard-registry";
import { normalizeMachineDefinition } from "./machine-config";
import type { MachineDefinition } from "./ports";
import type {
  ComputedStart,
  ComputedTransition,
  StartInput,
  TransitionComputer,
  TransitionInput,
} from "./transition-port";
import { rejectionCauseFor } from "./transition-port";

/**
 * The **XState transition computer** — today's implementation of the port in `transition-port.ts`, and the half of the
 * engine split (L29) that the cutover deletes (RFC-WORKFLOW-006 §7 step 6.1).
 *
 * It answers exactly one kind of question: *what does this event do to this state?* It has no storage, no event bus, no
 * clock, no log and no projection. Everything the old `engine.ts` did *around* that answer — the rejection log, the CAS
 * commit and transition row, the publish and relay marker, the post-commit projection pipeline,
 * `replayPersistedTransition` — is the orchestrator's (`engine.ts`), and it is exercised there with a **fake computer**, so
 * neither half hides behind the other.
 *
 * **The port is not here** (round 2, P1-8). `TransitionInput`, `ComputedTransition`, `TransitionComputer`,
 * `transitionOccurrenceKey` and the rejection's `cause` live in `transition-port.ts`, and the guard registry lives in
 * `guard-registry.ts`, because the deletion order keeps both: the orchestrator speaks the port, and the guards are the
 * vertical's predicates. Deleting this file must delete the XState *implementation* and the `xstate` dependency, not the
 * contract around it.
 *
 * ### The three-way answer, and the rejection's cause
 *
 * | Outcome | Meaning |
 * |---|---|
 * | `transitioned` | the event moved the machine (the orchestrator CAS-commits it) |
 * | `rejected` | the machine's own rule refused the event, with `cause: "unhandled" \| "guard" \| "self_transition"` |
 * | `failed` | the computer could not decide (a run failed, a step errored) — never published as a rejection |
 *
 * The `cause` exists because the three rejections are indistinguishable from the outside (`rejection`,
 * `transition-port.ts`): the shadow's `known_difference` classification (the recorded self-transition quirk) is only sound if
 * it can tell "the engine refused because nothing moved" from "the engine refused because the guard said no" — otherwise a
 * guard divergence on a self-edge would be excused as a known quirk (round 2, P1-7).
 */

/**
 * Today's computer: the stored JSON contract executed as an ephemeral XState actor.
 *
 * Each call builds, resolves and stops its own actor, so nothing survives between calls — the instance row is the only
 * state, which is what makes the orchestrator's CAS the single writer.
 */
export function createXStateTransitionComputer(): TransitionComputer {
  return {
    start({ definition, context }: StartInput): ComputedStart {
      return execute(definition, context, undefined);
    },

    compute({
      definition,
      currentState,
      context,
      event,
      params,
    }: TransitionInput): ComputedTransition {
      const execution = startActor(definition, context, currentState);
      try {
        const fromState = execution.state;
        execution.actor.send({ type: event, params });
        const snapshot = execution.actor.getSnapshot();
        const toState = stateValue(snapshot.value);
        const nextContext = snapshot.context as Record<string, unknown>;
        if (toState === fromState && sameContext(nextContext, context)) {
          // Three refusals look identical in the sentence below; the cause (read from the declaration) distinguishes them.
          return {
            status: "rejected",
            fromState,
            reason: `Event ${event} was rejected in state ${fromState}`,
            cause: rejectionCauseFor(definition, fromState, event),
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
                      const guard = registeredGuard(transition.guard!.type);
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
