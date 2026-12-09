import type { AggregateTypeDefinition } from "./ports";

/**
 * The **transition port** — the boundary the cutover swapped (RFC-WORKFLOW-006 §7 step 5/6.1, L31).
 *
 * | Module | What it is | After the cutover |
 * |---|---|---|
 * | `transition-port.ts` (this file) | the port, its three-way answer and the occurrence identity | **stays** — the orchestrator and the document computer both speak it |
 * | `domains/workflows/document-computer.ts` | the implementation production runs: it executes the published document | **the only implementation** |
 * | `transition-computer.ts` | the XState implementation of the port (+ the `xstate` dependency) | **deleted** (step 6.1) |
 * | `guard-registry.ts` | the named-predicate registry the old computer evaluated | **deleted** — the guard is data in the published document |
 * | `aggregate-type-definition.ts` | the shape validation the orchestrator needs | **stays** (replaces `aggregate-config.ts`'s normaliser) |
 *
 * The port is a module of its own (step 0, L30 round 2) precisely so the deletion could remove the computer without removing
 * the orchestrator's own type.
 */

/** What starting an instance needs: the definition, its start context and the tenant (a document computer starts a run). */
export interface StartInput {
  orgId: string;
  aggregateType: string;
  definition: AggregateTypeDefinition;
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
       * document computes the same sentence the aggregate did (RFC-006 §D3 requires it word for word).
       *
       * A rejection used to carry a **cause** (`unhandled` / `guard` / `self_transition`) as well. Its only reader was the
       * shadow's `known_difference` gate, which the cutover deleted (L31 round 2, review P2): the field was written by the
       * document computer, never persisted and never read, so it is gone rather than kept "for observability". If a
       * consumer ever needs to tell the three refusals apart, the definition answers it — `states[state].on[event]` is the
       * declaration — and that is where the cause used to be derived from.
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
  definition: AggregateTypeDefinition;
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
