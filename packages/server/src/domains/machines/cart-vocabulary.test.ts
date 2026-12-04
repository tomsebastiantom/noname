import { readFileSync } from "node:fs";
import {
  CART_MACHINE_NAME,
  CART_PAID_STATE,
  cartMachineDefinition,
} from "@noname/verticals/commerce/machines";
import { describe, expect, it } from "vitest";

/**
 * VER-03: core spelled the cart machine by hand — `machineName !== "cart"` in the provider-event worker and
 * `const CART_MACHINE = "cart"` in the scoped route lane — so renaming a state in `cart.json` left core comparing against
 * a string that no longer existed. The vertical owns the vocabulary; core reads it.
 */
const CORE_FILES = [
  "packages/server/src/domains/integrations/provider-event-worker.ts",
  "packages/server/src/domains/machines/http/routes/instances.ts",
];

describe("cart vocabulary has one owner", () => {
  it("the shared constants describe the machine it declares", () => {
    expect(CART_MACHINE_NAME).toBe(cartMachineDefinition.name);
    // The state the recovery path waits for must exist on the machine it names.
    expect(Object.keys(cartMachineDefinition.states)).toContain(CART_PAID_STATE);
  });

  it("core neither spells the vocabulary nor imports it from the vertical", () => {
    for (const file of CORE_FILES) {
      const source = readFileSync(file, "utf8");
      // The value comes from the composition root's manifest (VER-04), so core has no import of the constants at all.
      expect(source).not.toMatch(/CART_MACHINE_NAME/);
      expect(source).not.toMatch(/CART_PAID_STATE/);
      // A hand-written `"cart"` comparison is the drift this finding is about.
      expect(source).not.toMatch(/machineName\s*!==\s*"cart"/);
      expect(source).not.toMatch(/=\s*"cart";/);
      expect(source).not.toMatch(/currentState\s*!==\s*"paid"/);
    }
  });

  it("the manifest carries the vocabulary the wirings read", () => {
    const contribution = readFileSync("packages/verticals/src/commerce/capabilities.ts", "utf8");
    // One declaration: the manifest's cart fields are the vertical's own constants, not a second pair.
    expect(contribution).toMatch(
      /cart: \{ machineName: CART_MACHINE_NAME, paidState: CART_PAID_STATE \}/,
    );
  });
});
