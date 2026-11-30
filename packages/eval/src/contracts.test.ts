import { describe, expect, it } from "vitest";
import { validateActionContracts } from "./contracts";

/**
 * AUTH-08: the table typed `permission` as `string`, so a typo compiled and surfaced later as a capability
 * mismatch. The validator now checks the permission against the vocabulary, the same way it already checked roles.
 */
describe("action contract validation", () => {
  const valid = {
    checkout: {
      capability: "commerce.checkout",
      extension: "commerce",
      permission: "storefront:view",
      audience: ["customer"],
    },
  };

  it("accepts a contract whose permission and roles exist", () => {
    expect(() => validateActionContracts(valid)).not.toThrow();
  });

  it("rejects a permission that is not in the vocabulary", () => {
    expect(() =>
      validateActionContracts({
        ...valid,
        checkout: { ...valid.checkout, permission: "commerce:orders_vieww" },
      }),
    ).toThrow(/unknown permission "commerce:orders_vieww"/);
  });

  it("rejects a permission that is empty rather than a vocabulary member", () => {
    expect(() =>
      validateActionContracts({
        checkout: { ...valid.checkout, permission: "" },
      }),
    ).toThrow(/unknown permission/);
  });

  it("still rejects an unknown audience role", () => {
    expect(() =>
      validateActionContracts({
        checkout: { ...valid.checkout, audience: ["warehouse"] },
      }),
    ).toThrow(/unknown audience role "warehouse"/);
  });
});
