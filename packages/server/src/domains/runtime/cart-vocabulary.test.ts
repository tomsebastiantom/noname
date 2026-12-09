import { readFileSync } from "node:fs";
import {
  CART_AGGREGATE_TYPE,
  CART_PAID_STATE,
  cartAggregateType,
} from "@noname/verticals/commerce/aggregate-types";
import { describe, expect, it } from "vitest";

/**
 * VER-03: core spelled the cart aggregate by hand — `aggregateType !== "cart"` in the provider-event worker and
 * `const CART_AGGREGATE_TYPE = "cart"` in the scoped route lane — so renaming a state in `cart.json` left core comparing against
 * a string that no longer existed. The vertical owns the vocabulary; core reads it.
 */
const CORE_FILES = [
  "packages/server/src/domains/integrations/provider-event-worker.ts",
  "packages/server/src/domains/runtime/http/routes/instances.ts",
];

describe("cart vocabulary has one owner", () => {
  it("the shared constants describe the aggregate it declares", () => {
    expect(CART_AGGREGATE_TYPE).toBe(cartAggregateType.name);
    // The state the recovery path waits for must exist on the aggregate it names.
    expect(Object.keys(cartAggregateType.states)).toContain(CART_PAID_STATE);
  });

  it("core neither spells the vocabulary nor imports it from the vertical", () => {
    for (const file of CORE_FILES) {
      const source = readFileSync(file, "utf8");
      // The value comes from the composition root's manifest (VER-04), so core has no import of the constants at all.
      expect(source).not.toMatch(/CART_AGGREGATE_TYPE/);
      expect(source).not.toMatch(/CART_PAID_STATE/);
      // A hand-written `"cart"` comparison is the drift this finding is about.
      expect(source).not.toMatch(/aggregateType\s*!==\s*"cart"/);
      expect(source).not.toMatch(/=\s*"cart";/);
      expect(source).not.toMatch(/currentState\s*!==\s*"paid"/);
    }
  });

  it("the manifest carries the vocabulary the wirings read", () => {
    const contribution = readFileSync("packages/verticals/src/commerce/capabilities.ts", "utf8");
    // One declaration: the manifest's cart fields are the vertical's own constants, not a second pair.
    expect(contribution).toMatch(
      /cart: \{ aggregateType: CART_AGGREGATE_TYPE, paidState: CART_PAID_STATE \}/,
    );
  });
});
