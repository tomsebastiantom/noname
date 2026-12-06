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
 */
describe("the forms HTTP census", () => {
  const FILE = "packages/server/src/domains/forms/http/routes.ts";

  it("counts every route, every responder and every validated payload", () => {
    const entry = census()[FILE];
    expect(entry).toBeDefined();
    expect(entry).toEqual({ routes: 18, responders: 17, parsed: 17 });
  });

  it("has no unvalidated responder, which is the property the numbers protect", () => {
    const entry = census()[FILE];
    if (!entry) throw new Error("census missing for the forms routes");
    expect(entry.responders - entry.parsed).toBe(0);
  });
});
