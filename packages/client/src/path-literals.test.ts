import { describe, expect, it } from "vitest";
import { countPathLiterals } from "./path-literals.test-helper";

/**
 * CON-03's numerator: client `/api/…` path literals.
 *
 * Migration finished 2026-12-14: the seven remaining literals moved to route constants/helpers in
 * `@noname/contracts`; the snapshot and the `scripts/path-literals.mts` writer were removed.
 * The guard is now zero-tolerance: any quoted `/api/...` literal in client source fails.
 *
 * Limitation: lexical, so a path assembled by concatenation is invisible; route helpers are the
 * convention, not only this test.
 */
describe("client path literals", () => {
  it("has no hand-spelled /api/ path literal", () => {
    expect(countPathLiterals()).toEqual({});
  });
});
