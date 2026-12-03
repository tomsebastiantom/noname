/**
 * The time seam for the commerce vertical (VER-08).
 *
 * A projection that reads the process clock cannot be replayed: the same stored events produce a different "when" on every run. Injecting the clock makes time an input,
 * which is what lets a test state it and a replay reproduce it.
 */
export type Clock = { now(): Date };

/** The default: real time. Named so the injection point is visible rather than implicit. */
export const systemClock: Clock = { now: () => new Date() };
