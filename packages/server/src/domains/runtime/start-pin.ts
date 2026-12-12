import { ValidationError } from "../../kernel/errors/domain-error";
import type { StateMachineDocumentResolver } from "../workflows/state-machine-version-map";

/**
 * **Which definition version a new instance may start on** — the start half of the pin (L31 round 2, review P1-4).
 *
 * The transition half was already pinned: an instance's `(stateMachine, typeVersion, event)` resolves to a *published*
 * document, and a pin with no document fails loudly (`NoTranslatedDocumentError`). Start was not: `engine.start` loaded the
 * **newest** `state_machines` row and pinned the instance to it, so any definition edit (or a fresh tenant's seeded v1,
 * before its version has been published) created instances whose very next event could not be computed. The failure landed on
 * the first transition instead of on the start, which is one step too late: the caller believes a cart exists.
 *
 * The fix is a port, not a guess: composition answers from the same version map the transition path uses
 * ({@link createStateMachineStartPin}), and the engine refuses a start it cannot pin ({@link StateMachineStartRefusedError}).
 *
 * **The rule the composition implements** (`StateMachineDocumentResolver.startableVersion`): the highest version whose
 * *every* declared event resolves to a published document. A version with no documents is not startable — an instance there
 * could never move — and a version with *some* documents is not startable either, because its first missing event would
 * strand the instance. A definition row added by `define` without the translation+publish step therefore changes nothing for
 * new instances, which is the honest behaviour: the published estate is the system of record, and the definition table is
 * the input of the translation.
 */
export interface StateMachineStartPin {
  /**
   * The version a new instance of this state machine should pin, or **`null`** when nothing is startable.
   *
   * `null` is not "no version": it is "the estate cannot serve this state machine", and the engine turns it into a named refusal.
   */
  versionFor(orgId: string, stateMachine: string): Promise<number | null>;
}

/**
 * A start that cannot be pinned — the estate has no published document set for any version of this state machine.
 *
 * A `ValidationError` because the caller named a state machine the deployment cannot start: not a 500, not a retryable
 * conflict. The message names the operator action, because the realistic cause is a machine version that has not been
 * published yet.
 */
export class StateMachineStartRefusedError extends ValidationError {
  constructor(orgId: string, stateMachine: string) {
    super(
      "stateMachine",
      `no published compiled document set serves any version of state machine "${stateMachine}" in org ${orgId}; ` +
        "publish the state machine version (POST /api/runtime/definitions/:name/publish) before starting instances",
    );
    this.name = "StateMachineStartRefusedError";
  }
}

/** The composition binding: the resolver's map answers the start question too. */
export function createStateMachineStartPin(
  resolver: Pick<StateMachineDocumentResolver, "startableVersion">,
): StateMachineStartPin {
  return {
    versionFor(orgId, stateMachine) {
      return resolver.startableVersion({ orgId, stateMachine });
    },
  };
}
