import { describe, expect, it } from "vitest";
import {
  countPathLiterals,
  readSnapshot,
  regressions,
  staleness,
  totalLiterals,
} from "../../../packages/client/tools/path-literals";

/**
 * CON-03's numerator: client `/api/…` path literals, **149 in 31 files** (the audit estimated ~158).
 *
 * The guard lives here, in `packages/server/src`, because the census tool reads the filesystem and sits outside the client's
 * `rootDir`; the server tsconfig excludes `*.test.ts`, and vitest runs this regardless. Same arrangement as the sibling
 * boundary-cast guard.
 *
 * A literal is a path a client module spells itself instead of importing a route constant, so a server-side rename compiles
 * everywhere and 404s at runtime.
 *
 * Ratchet: no file may grow, the total may not grow, and the snapshot must stay current in both directions — a migrated file
 * has to be dropped from it, and a file the scan newly sees has to be added.
 *
 * Limitation: lexical, and a floor. A path built by concatenation or inside a nested template is not counted, so the true
 * number of hand-spelled paths is higher than 149.
 */
describe("client path literals", () => {
  const counts = countPathLiterals();
  const snapshot = readSnapshot();

  it("does not grow the total", () => {
    expect(totalLiterals(counts)).toBeLessThanOrEqual(totalLiterals(snapshot));
  });

  it("does not grow a file", () => {
    const grown = regressions(counts, snapshot).map(
      (entry) => `${entry.file}: ${entry.from} → ${entry.to}`,
    );

    expect(grown).toEqual([]);
  });

  it("keeps the snapshot current in both directions", () => {
    // A migrated file must be dropped, and a file the scan newly sees must be added — `scripts/path-literals.mts --write`.
    expect(staleness(counts, snapshot)).toEqual([]);
  });

  it("records every file the lexical scan sees", () => {
    // Named carefully: this asserts the snapshot matches the *scan*, not that every hand-spelled path in the codebase is
    // counted — a concatenated path is invisible here.
    const unrecorded = Object.keys(counts).filter((file) => !(file in snapshot));

    expect(unrecorded).toEqual([]);
  });
});
