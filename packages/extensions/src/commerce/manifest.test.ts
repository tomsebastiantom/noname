import { actionContracts, commerceActionSchemas } from "@noname/catalog";
import { describe, expect, it } from "vitest";
import { commerceActions } from "./actions";
import { catalogOverrides, hostApiVersion, permissions } from "./registry";

/**
 * EXT-03: an extension declared UI, never authority. Ten handlers were exported while five actions were declared,
 * so the five order mutations were reachable with no statement anywhere. These guards make the declaration the
 * enforced record of what commerce may do.
 */
describe("commerce declares the actions it exposes", () => {
  it("declares an action for every handler", () => {
    const declared = new Set(Object.keys(commerceActionSchemas));
    const implemented = new Set(Object.keys(commerceActions));

    expect([...implemented].filter((name) => !declared.has(name))).toEqual([]);
  });

  it("has a handler for every declared action", () => {
    const declared = new Set(Object.keys(commerceActionSchemas));
    const implemented = new Set(Object.keys(commerceActions));

    expect([...declared].filter((name) => !implemented.has(name))).toEqual([]);
  });

  it("declares the host API version and the permissions it expects enforced", () => {
    expect(hostApiVersion).toBe("1");
    expect(permissions.length).toBeGreaterThan(0);
    for (const permission of permissions) {
      expect(permission).toMatch(/^[a-z]+:[a-z_]+$/);
    }
  });

  it("keeps the declared overrides explicit", () => {
    expect(catalogOverrides).toEqual(["Pagination"]);
  });

  it("maps every declared action that crosses a capability to a contract", () => {
    for (const name of Object.keys(commerceActionSchemas)) {
      const contract = actionContracts[name];
      if (!contract) continue;
      expect(permissions).toContain(contract.permission);
    }
  });
});
