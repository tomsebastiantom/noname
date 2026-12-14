import { describe, expect, it } from "vitest";
import { countCopy, countInSource } from "./no-hardcoded-copy.test-helper";

/**
 * The hardcoded-copy ratchet (AUDIT-HARDCODED-COPY, 2026-12-12).
 *
 * `bc252ba7` fixed one failure panel whose sentences were written by the code that decided them; the sweep that
 * followed found 328 sibling sites in 53 files. Migration finished 2026-12-14: all 280 remaining sites moved to flat
 * label props/defaults/seed, the allowlist and writer script were deleted, and this guard is now zero-tolerance.
 *
 * The guard lives next to the client source it counts, in `packages/client/src`, and is imported only by tests;
 * the browser bundle never reaches it.
 */
describe("hardcoded UI copy", () => {
  it("has no hardcoded copy site in client TSX", () => {
    expect(countCopy()).toEqual({});
  });

  it("finds all three classes in a source fixture", () => {
    const counts = countInSource(
      [
        'export const A = () => <p className="x">Or describe it</p>;',
        'export const B = () => <input placeholder="en-US (optional)" />;',
        'export const C = () => <button aria-label="Select every submission" />;',
        'export const D = () => <span title="Insert video block" />;',
      ].join("\n"),
    );

    expect(counts).toEqual({ jsx: 1, placeholder: 1, accessible: 2 });
  });
});
