import { describe, expect, it } from "vitest";
import { census } from "../../../../tools/route-contracts";

/**
 * The census of this file, pinned (CON-01/CON-03).
 *
 * The route/contract census is **lexical**, and a `/*`-shaped sequence inside a line comment used to swallow every
 * route after it: this file's census read 11 routes / 9 responders / 9 parsed instead of 18/17/17, so the
 * "fully contracted domain" ratchet was protecting half the file and a new unparsed responder could have slipped
 * through the swallowed region unnoticed. The tool now strips line comments first (and the offending comment spells
 * the path without the asterisk), and this assertion makes a silent regression in *this* file impossible: the numbers
 * only move when somebody deliberately adds or removes a route.
 *
 * **The ceiling is a load allowance, not "no timeout"** — the same reasoning as the global `testTimeout` in
 * `vitest.config.ts`, and measured rather than guessed: one `census()` call is a scan of the whole repository, ~1.4 s
 * with an idle machine but **13–19 s** while the rest of this directory's files are being transformed in parallel.
 * Against the global 15 s it failed as `Test timed out in 15000ms` (lane L45, 2026-12-09) while passing alone, which
 * is a false alarm about the census numbers and costs a lane a re-run to disprove. The assertion is unchanged; only
 * the time the scan is allowed to take.
 */
const CENSUS_TIMEOUT_MS = 60_000;

describe("the forms HTTP census", () => {
  const FILE = "packages/server/src/domains/forms/http/routes.ts";

  it(
    "counts every route, every responder and every validated payload",
    () => {
      const entry = census()[FILE];
      expect(entry).toBeDefined();
      expect(entry).toEqual({ routes: 18, responders: 17, parsed: 17 });
    },
    CENSUS_TIMEOUT_MS,
  );

  it(
    "has no unvalidated responder, which is the property the numbers protect",
    () => {
      const entry = census()[FILE];
      if (!entry) throw new Error("census missing for the forms routes");
      expect(entry.responders - entry.parsed).toBe(0);
    },
    CENSUS_TIMEOUT_MS,
  );
});
