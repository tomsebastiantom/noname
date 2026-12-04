import { ALL_DOMAIN_EVENTS } from "../../domain-events";

/**
 * Metric labels must come from a bounded set.
 *
 * The event-bus failure counter labelled by whatever string the publisher passed, so a typo or an ad-hoc event name
 * minted a new time series per occurrence — an unbounded label set in the one place an operator watches during an
 * incident (SRV-C-09). Known events keep their name; anything else is counted as `"other"`, which is a signal of
 * its own rather than a memory leak in the metrics backend.
 */
const KNOWN_EVENTS: ReadonlySet<string> = new Set(ALL_DOMAIN_EVENTS);

export function boundedEventLabel(event: string): string {
  return KNOWN_EVENTS.has(event) ? event : "other";
}
