import type { MachineDefinition } from "./ports";

/**
 * The **transition port** — the boundary the cutover swaps, extracted so deleting the XState implementation does not delete
 * the port (RFC-WORKFLOW-006 §7 step 6.0, L30 round 2's P1-8).
 *
 * The split below is the whole point of this file:
 *
 * | Module | What it is | Survives the deletion (§7 step 6)? |
 * |---|---|---|
 * | `transition-port.ts` (this file) | the port, its three-way answer and the occurrence identity | **yes** — the orchestrator and the document computer both speak it |
 * | `transition-computer.ts` | the XState **implementation** of the port (+ the `xstate` dependency) | **no** — step 6.1 deletes it |
 * | `guard-registry.ts` | the named-predicate registry the computers evaluate | **yes** — the guard predicates are the vertical's rules, not the XState path |
 * | `machine-config.ts` | the definition normaliser the orchestrator uses | **yes** |
 *
 * Before this extraction the port lived inside `transition-computer.ts`, so "delete the transition computer" would have
 * deleted the orchestrator's own type — the deletion order's step 1 was not executable as written.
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
   * The XState implementation is synchronous internally; `Promise` is in the signature because the cutover's computer
   * executes a workflow run, which is async.
   */
  compute(input: TransitionInput): ComputedTransition | Promise<ComputedTransition>;
}

/**
 * The **cause of a rejection**, read from the definition rather than from the answer's shape.
 *
 * Both computers use this, so a comparison of their refusals compares like with like: the engine's reasons and the document's
 * reasons are the same three, derived from the same declaration. A computer may only answer `self_transition` for a
 * definition that declares an unguarded move to the same state — the one refusal that is the engine's write-path quirk
 * (RFC-006 §2.2 #10) and not a definition rule.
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
