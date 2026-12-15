import {
  assertCapabilityPermissionReferences,
  isKnownPermission,
  registeredVerticalRolePermissions,
  registerVerticalManifest,
  verticalPermissionOwner,
} from "@noname/auth";
import { describe, expect, it } from "vitest";
import { commerceEvidencePermissions } from "./evidence";
import { COMMERCE_PERMISSION_KEYS, commerceManifest } from "./manifest";

/**
 * The commerce manifest against the real validator (VER-03 item 7).
 *
 * These tests are the vertical's half of the contract: they prove the manifest the server registers is
 * one the validator accepts, that the seeded role bundles are the manifest's own, and that the
 * kernel's projection tables reference the name this manifest actually declares. The kernel's half
 * (`packages/auth/src/vertical-permissions.test.ts`) proves every rejection rule.
 */
describe("commerceManifest", () => {
  it("registers with the real validator, so its keys are owned by this vertical", () => {
    registerVerticalManifest(commerceManifest);
    expect(verticalPermissionOwner(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW)).toBe("commerce");
    expect(verticalPermissionOwner(COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE)).toBe("commerce");
    expect(isKnownPermission(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW)).toBe(true);
  });

  it("seeds exactly the roles the manifest declares (no hand-written second list)", () => {
    registerVerticalManifest(commerceManifest);
    const seed = registeredVerticalRolePermissions();
    expect(seed["commerce:viewer"]).toEqual([COMMERCE_PERMISSION_KEYS.ORDERS_VIEW]);
    expect(seed["commerce:operator"]).toEqual([
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
    ]);
    // The seeded roles ARE the manifest's roles, read back: a role added to one and not the other fails here.
    expect(Object.keys(seed).sort()).toEqual(Object.keys(commerceManifest.roles).sort());
    for (const [role, permissions] of Object.entries(commerceManifest.roles)) {
      expect(seed[role]).toEqual(permissions);
    }
  });

  it("declares two permissions and grants every one of them", () => {
    expect(commerceManifest.permissions.map((permission) => permission.key)).toEqual([
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
    ]);
    const granted = new Set(Object.values(commerceManifest.roles).flat());
    for (const permission of commerceManifest.permissions) {
      expect(granted.has(permission.key)).toBe(true);
    }
  });

  it("leaves the platform projection tables with no commerce reference of their own", () => {
    // The Orders panel and nav item carry their own permission in the extension's admin panel declaration
    // (`@noname/extensions/admin-panels`), which the origin merges into the projection. The kernel table must
    // not hold a second copy, so registering this manifest only has to keep the platform references clean.
    registerVerticalManifest(commerceManifest);
    expect(() => assertCapabilityPermissionReferences()).not.toThrow();
  });

  it("names its own permission in the evidence map rather than the kernel's copy", () => {
    for (const permission of Object.values(commerceEvidencePermissions.recordTypes)) {
      expect(permission).toBe(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW);
    }
    for (const permission of Object.values(commerceEvidencePermissions.subjectTypes)) {
      expect(permission).toBe(COMMERCE_PERMISSION_KEYS.ORDERS_VIEW);
    }
  });
});
