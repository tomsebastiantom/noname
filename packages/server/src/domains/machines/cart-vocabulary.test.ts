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

  it("core imports the machine name instead of spelling it", () => {
    for (const file of CORE_FILES) {
      const source = readFileSync(file, "utf8");
      expect(source).toMatch(/CART_MACHINE_NAME/);
      // A hand-written `"cart"` comparison is the drift this finding is about.
      expect(source).not.toMatch(/machineName\s*!==\s*"cart"/);
      expect(source).not.toMatch(/=\s*"cart";/);
    }
  });

  it("the worker no longer compares against a literal paid state", () => {
    const worker = readFileSync(CORE_FILES[0] ?? "", "utf8");
    expect(worker).not.toMatch(/currentState\s*!==\s*"paid"/);
    expect(worker).toMatch(/CART_PAID_STATE/);
  });
});
