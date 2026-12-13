import { describe, expect, it } from "vitest";
import {
  compareCopy,
  countCopy,
  countInSource,
  readAllowlist,
  totalCopy,
} from "../../../packages/client/tools/no-hardcoded-copy";

/**
 * The hardcoded-copy ratchet (AUDIT-HARDCODED-COPY, 2026-12-12).
 *
 * `bc252ba7` fixed one failure panel whose sentences were written by the code that decided them; the sweep that
 * followed found 328 sibling sites in 53 files. Nothing checked the class — that is why it could regrow after the
 * 2026-08-07 audit named it. This is the check: a per-file count that may only fall, one reviewed conversion at a
 * time, exactly the shape `boundary-casts.test.ts` uses for CON-01.
 *
 * The guard lives here, in `packages/server/src`, for the same reason as the boundary-cast counter: the counter is a
 * Node tool outside the client's `rootDir`, the server tsconfig excludes `*.test.ts`, and vitest runs it regardless.
 */
describe("hardcoded UI copy", () => {
  const current = countCopy();
  const allowed = readAllowlist();

  it("matches the allowlist exactly", () => {
    // One line per disagreement: a new literal, a grown file, a decrease the allowlist has not written down yet, or
    // an entry for a file that no longer carries copy. `node scripts/no-hardcoded-copy.mts` prints the same lines.
    expect(compareCopy(current, allowed)).toEqual([]);
  });

  it("reports the same total the snapshot was built from", () => {
    expect(totalCopy(current)).toBe(totalCopy(allowed));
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

  describe("the comparator", () => {
    const entry = (jsx: number, placeholder = 0, accessible = 0) => ({
      jsx,
      placeholder,
      accessible,
    });

    it("fails a file that grew", () => {
      const issues = compareCopy({ "a.tsx": entry(3) }, { "a.tsx": entry(2) });

      expect(issues).toEqual(["copy grew: a.tsx jsx 2 → 3"]);
    });

    it("fails a file that is not in the allowlist at all", () => {
      const issues = compareCopy({ "b.tsx": entry(1) }, {});

      expect(issues).toEqual([
        "new copy site: b.tsx (1 jsx, 0 placeholder, 0 accessible) — move it to the label bundle or argue for it here",
      ]);
    });

    it("fails a stale entry, so the list cannot drift behind a conversion", () => {
      const issues = compareCopy({}, { "c.tsx": entry(2) });

      expect(issues).toEqual([
        "stale allowlist entry: c.tsx has no literals left — delete the entry",
      ]);
    });

    it("fails a decrease the allowlist has not recorded — that is what makes it a ratchet", () => {
      const issues = compareCopy({ "d.tsx": entry(0, 1, 0) }, { "d.tsx": entry(0, 2, 0) });

      expect(issues).toEqual(["lower the allowlist: d.tsx placeholder 2 → 1"]);
    });

    it("passes when every file matches", () => {
      const counts = { "e.tsx": entry(2, 1, 0) };

      expect(compareCopy(counts, counts)).toEqual([]);
    });
  });
});
