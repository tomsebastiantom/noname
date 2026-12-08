import type { MachineDefinition } from "./ports";

/**
 * The **transition port** — the boundary the cutover swapped (RFC-WORKFLOW-006 §7 step 5/6.1, L31).
 *
 * | Module | What it is | After the cutover |
 * |---|---|---|
 * | `transition-port.ts` (this file) | the port, its three-way answer and the occurrence identity | **stays** — the orchestrator and the document computer both speak it |
 * | `domains/workflows/document-computer.ts` | the implementation production runs: it executes the published document | **the only implementation** |
 * | `transition-computer.ts` | the XState implementation of the port (+ the `xstate` dependency) | **deleted** (step 6.1) |
 * | `guard-registry.ts` | the named-predicate registry the old computer evaluated | **deleted** — the guard is data in the published document |
 * | `machine-definition.ts` | the shape validation the orchestrator needs | **stays** (replaces `machine-config.ts`'s normaliser) |
 *
 * The port is a module of its own (step 0, L30 round 2) precisely so the deletion could remove the computer without removing
 * the orchestrator's own type.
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

/**
 * Why the machine refused an event. The **cause** is a field rather than a re-derivation from the rejected shape because two
 * of the three are indistinguishable from outside (round 2, P1-7): the engine emits one sentence for all of them, and a
 * comparison that had to guess would excuse a guard divergence on a self-edge as "the self-transition quirk".
 *
 * - `unhandled` — the state declares no transition for this event;
 * - `guard` — the transition exists and its named guard returned false (or was not registered: fail closed);
 * - `self_transition` — the declared edge moves the state to itself with no context change, which the engine reports as a
 *   rejection (RFC-006 §2.2 #10; the translator reports it as `self_transition_written_as_success`).
 */
export type RejectionCause = "unhandled" | "guard" | "self_transition";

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
      cause: RejectionCause;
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
 * globally unique without the org prefix; the org is still passed to the computer separately because the run it creates is
 * tenant-scoped.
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
   * `Promise` is in the signature because the production computer executes a workflow run; a test double may answer
   * synchronously.
   */
  compute(input: TransitionInput): ComputedTransition | Promise<ComputedTransition>;
}

/**
 * The **cause of a rejection**, read from the definition rather than from the answer's shape.
 *
 * The document computer derives it, so the engine's sentence and the cause stay consistent, and a consumer can tell "the
 * state declares no such edge" from "the guard refused" from the recorded self-transition quirk (RFC-006 §2.2 #10) without
 * parsing prose. A computer may only answer `self_transition` for a definition that declares an unguarded move to the same
 * state.
 */
export function rejectionCauseFor(
  definition: MachineDefinition,
  state: string,
  event: string,
): RejectionCause {
  const declared = definition.states[state]?.on?.[event];
  if (!declared) return "unhandled";
  if (declared.guard) return "guard";
  return "self_transition";
}
