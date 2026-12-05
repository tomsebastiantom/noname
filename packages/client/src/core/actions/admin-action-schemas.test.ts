import { adminActionSchemas } from "@noname/catalog";
import { describe, expect, it } from "vitest";
import { formsAdminActions } from "./forms-admin";

/**
 * The catalogue is the vocabulary a spec author writes against; the handlers are what `execute` can run.
 * They had drifted: this panel executed `loadFormShareAdmin`, the four export-preset actions and the
 * three AI actions while `admin-actions.ts` declared none of them (D-011). A missing declaration is
 * invisible until someone authors a spec, so the gap is ratcheted here instead of being re-documented
 * per lane.
 *
 * The reverse direction is deliberately not asserted: `adminActionSchemas` also declares actions owned by
 * other surfaces (platform, integrations), and requiring every declared action to be a forms handler
 * would be a false failure.
 */
describe("the catalogue declares every forms admin action", () => {
  it("has a schema for each handler the panel can execute", () => {
    const declared = new Set(Object.keys(adminActionSchemas));
    const missing = Object.keys(formsAdminActions).filter((name) => !declared.has(name));
    expect(missing).toEqual([]);
  });
});
