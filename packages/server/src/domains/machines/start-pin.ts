import { ValidationError } from "../../kernel/errors/domain-error";
import type { MachineDocumentResolver } from "../workflows/machine-version-map";

/**
 * **Which definition version a new instance may start on** — the start half of the pin (L31 round 2, review P1-4).
 *
 * The transition half was already pinned: an instance's `(machine, definitionVersion, event)` resolves to a *published*
 * document, and a pin with no document fails loudly (`NoTranslatedDocumentError`). Start was not: `engine.start` loaded the
 * **newest** `machine_definitions` row and pinned the instance to it, so any definition edit (or a fresh tenant's seeded v1,
 * before an operator runs the backfill) created instances whose very next event could not be computed. The failure landed on
 * the first transition instead of on the start, which is one step too late: the caller believes a cart exists.
 *
 * The fix is a port, not a guess: composition answers from the same version map the transition path uses
 * ({@link createMachineStartPin}), and the engine refuses a start it cannot pin ({@link MachineStartRefusedError}).
 *
 * **The rule the composition implements** (`MachineDocumentResolver.startableVersion`): the highest version whose
 * *every* declared event resolves to a published document. A version with no documents is not startable — an instance there
 * could never move — and a version with *some* documents is not startable either, because its first missing event would
 * strand the instance. A definition row added by `define` without the translation+publish step therefore changes nothing for
 * new instances, which is the honest behaviour: the published estate is the system of record, and the definition table is
 * the input of the translation.
 */
export interface MachineStartPin {
  /**
   * The version a new instance of this machine should pin, or **`null`** when nothing is startable.
   *
   * `null` is not "no version": it is "the estate cannot serve this machine", and the engine turns it into a named refusal.
   */
  versionFor(orgId: string, machineName: string): Promise<number | null>;
}

/**
 * A start that cannot be pinned — the estate has no published document set for any version of this machine.
 *
 * A `ValidationError` because the caller named a machine the deployment cannot start: not a 500, not a retryable conflict.
 * The message names the operator action, because the realistic cause is a tenant that has not had the backfill applied.
 */
export class MachineStartRefusedError extends ValidationError {
  constructor(orgId: string, machineName: string) {
    super(
      "machineName",
      `no published translated document set serves any version of machine "${machineName}" in org ${orgId}; ` +
        "apply the machine backfill for this tenant (plan:machine-backfill --apply) before starting instances",
    );
    this.name = "MachineStartRefusedError";
  }
}

/** The composition binding: the resolver's map answers the start question too. */
export function createMachineStartPin(
  resolver: Pick<MachineDocumentResolver, "startableVersion">,
): MachineStartPin {
  return {
    versionFor(orgId, machineName) {
      return resolver.startableVersion({ orgId, machine: machineName });
    },
  };
}
