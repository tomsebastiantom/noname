import { describe, expect, it } from "vitest";
import { contractTypeRedeclarations } from "./contract-type-homes.test-helper";

/**
 * CON-03 §5.1, mechanically: a type that `@noname/contracts` exports must not be structurally redeclared elsewhere.
 *
 * Before this, the rule existed only as a two-name pattern list inside a client test, so re-copying any other wire shape passed CI
 * green. The names are now derived from the package's own exports, and derived aliases (`type X = ImportedX`) are deliberately not
 * violations — that is the fix, not the crime.
 */
describe("contract types have one home", () => {
  it("has no structural copy outside the contract package", () => {
    expect(contractTypeRedeclarations()).toEqual([]);
  });
});
