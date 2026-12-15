import { isKnownPermission } from "@noname/auth";
import { assertExtensionAdminPermissionReferences } from "@noname/extensions/admin-panels";
import { COMMERCE_PERMISSION_KEYS } from "@noname/verticals/commerce";
import { describe, expect, it } from "vitest";
import { createCommerceStaticManifest } from "./commerce";

/**
 * Boot registration is a side effect of the first composition step, so this is the test that proves the
 * validator is wired rather than merely available (VER-03 item 7).
 */
describe("vertical permission registration at boot", () => {
  it("registers the commerce manifest when the static composition is created", () => {
    // Nothing has registered yet in this module graph: the vocabulary is closed.
    expect(isKnownPermission(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW)).toBe(false);

    createCommerceStaticManifest();

    expect(isKnownPermission(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW)).toBe(true);
    expect(isKnownPermission(COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE)).toBe(true);
    expect(() => assertExtensionAdminPermissionReferences()).not.toThrow();
  });

  it("is idempotent, so a re-entered composition path cannot fail spuriously", () => {
    expect(() => createCommerceStaticManifest()).not.toThrow();
  });
});
