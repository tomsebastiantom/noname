import { describe, expect, it } from "vitest";
import { countCasts } from "./boundary-casts.test-helper";

/**
 * CON-01's remaining work was prose — "the other ~296 routes still cast" — with no number anything could check, so a migrated
 * family could regress and a new cast could appear unseen.
 *
 * Migration finished 2026-12-14: the 10 remaining cast sites moved onto contract schemas/parsed transports,
 * the allowlist and writer script were deleted, and this guard is now zero-tolerance. A read whose payload
 * type is declared by cast (`apiFetch<T>`, `apiFetchData<T>`, `unwrapData<T>`, `json() as X`) fails here.
 */
describe("client boundary casts", () => {
  it("has no unchecked API response cast", () => {
    expect(countCasts()).toEqual({});
  });
});
