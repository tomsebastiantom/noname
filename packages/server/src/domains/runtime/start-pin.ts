import { ValidationError } from "../../kernel/errors/domain-error";
import type { AggregateTypeDocumentResolver } from "../workflows/aggregate-type-version-map";

/**
 * **Which definition version a new instance may start on** — the start half of the pin (L31 round 2, review P1-4).
 *
 * The transition half was already pinned: an instance's `(aggregate, typeVersion, event)` resolves to a *published*
 * document, and a pin with no document fails loudly (`NoTranslatedDocumentError`). Start was not: `engine.start` loaded the
 * **newest** `aggregate_types` row and pinned the instance to it, so any definition edit (or a fresh tenant's seeded v1,
 * before an operator runs the backfill) created instances whose very next event could not be computed. The failure landed on
 * the first transition instead of on the start, which is one step too late: the caller believes a cart exists.
 *
 * The fix is a port, not a guess: composition answers from the same version map the transition path uses
 * ({@link createAggregateStartPin}), and the engine refuses a start it cannot pin ({@link AggregateStartRefusedError}).
 *
 * **The rule the composition implements** (`AggregateTypeDocumentResolver.startableVersion`): the highest version whose
 * *every* declared event resolves to a published document. A version with no documents is not startable — an instance there
 * could never move — and a version with *some* documents is not startable either, because its first missing event would
 * strand the instance. A definition row added by `define` without the translation+publish step therefore changes nothing for
 * new instances, which is the honest behaviour: the published estate is the system of record, and the definition table is
 * the input of the translation.
 */
export interface AggregateStartPin {
  /**
   * The version a new instance of this aggregate should pin, or **`null`** when nothing is startable.
   *
   * `null` is not "no version": it is "the estate cannot serve this aggregate", and the engine turns it into a named refusal.
   */
  versionFor(orgId: string, aggregateType: string): Promise<number | null>;
}

/**
 * A start that cannot be pinned — the estate has no published document set for any version of this aggregate.
 *
 * A `ValidationError` because the caller named an aggregate the deployment cannot start: not a 500, not a retryable conflict.
 * The message names the operator action, because the realistic cause is a tenant that has not had the backfill applied.
 */
export class AggregateStartRefusedError extends ValidationError {
  constructor(orgId: string, aggregateType: string) {
    super(
      "aggregateType",
      `no published translated document set serves any version of aggregate "${aggregateType}" in org ${orgId}; ` +
        "apply the aggregate backfill for this tenant (plan:aggregate-backfill --apply) before starting instances",
    );
    this.name = "AggregateStartRefusedError";
  }
}

/** The composition binding: the resolver's map answers the start question too. */
export function createAggregateStartPin(
  resolver: Pick<AggregateTypeDocumentResolver, "startableVersion">,
): AggregateStartPin {
  return {
    versionFor(orgId, aggregateType) {
      return resolver.startableVersion({ orgId, aggregate: aggregateType });
    },
  };
}
