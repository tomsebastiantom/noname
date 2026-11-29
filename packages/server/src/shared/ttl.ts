/**
 * Randomized TTL for cache entries written by potentially many processes (the tenant manifest is the
 * first user). Without jitter, every process that writes the same logical key around the same time
 * expires it at the same time too, so the refill load arrives as one spike instead of a steady
 * trickle. Uniform in `[1 - ratio, 1 + ratio] * baseMs`, rounded to whole milliseconds.
 */
export function jitteredTtlMs(baseMs: number, ratio = 0.1): number {
  if (!Number.isFinite(baseMs) || baseMs < 0) {
    throw new RangeError(
      `TTL base must be a finite, non-negative number of ms, received ${baseMs}`,
    );
  }
  // Clamping the ratio keeps the contract (never negative, never more than all of it) even if a
  // caller passes something nonsensical.
  const spread = Math.min(Math.max(ratio, 0), 1);
  const jittered = baseMs * (1 + (Math.random() * 2 - 1) * spread);
  // Never 0: a zero-millisecond TTL would delete the key instead of caching it.
  return Math.max(1, Math.round(jittered));
}
