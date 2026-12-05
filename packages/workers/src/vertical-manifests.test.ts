import { isVerticalRole, verticalPermissionsForRoleKeys } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { registerEdgeVerticalManifests } from "./vertical-manifests";

/**
 * The edge may only assert a role key a registered vertical manifest declares (D-001c), and
 * registration is per process. Without this call the filter has no declarations to match and a
 * vertical grant is dropped at exactly the boundary the D-001c fix is about.
 */
describe("edge vertical declarations", () => {
  it("makes the commerce role keys declaration-visible in the edge process", () => {
    registerEdgeVerticalManifests();

    expect(isVerticalRole("commerce:operator")).toBe(true);
    expect(isVerticalRole("commerce:viewer")).toBe(true);
    // Same namespace, declared by nobody: a typo or an unregistered vertical must not become assertable.
    expect(isVerticalRole("commerce:ghost")).toBe(false);
    expect(verticalPermissionsForRoleKeys(["commerce:operator"])).toEqual([
      "commerce:orders_view",
      "commerce:orders_manage",
    ]);
  });

  it("is idempotent, so a re-entered init cannot fail startup", () => {
    registerEdgeVerticalManifests();

    expect(() => registerEdgeVerticalManifests()).not.toThrow();
    expect(isVerticalRole("commerce:operator")).toBe(true);
  });
});
