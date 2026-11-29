import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { permissionsForAssertedRoles } from "./schema-permissions";

/**
 * The edge asserts whatever role keys the token carried. A staff role (`admin`) and a service role live in two
 * different tables, and expanding only the service table is what silently dropped every admin panel for an
 * authorized operator. These tests pin both families.
 */
describe("permissionsForAssertedRoles", () => {
  it("expands a staff role asserted by the edge", () => {
    const permissions = permissionsForAssertedRoles(["admin"]);
    expect(permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(permissions).toContain(PERMISSIONS.CONTENT_PUBLISH);
  });

  it("expands a read-only staff role without granting writes", () => {
    const permissions = permissionsForAssertedRoles(["analyst"]);
    expect(permissions).toContain(PERMISSIONS.ANALYTICS_VIEW);
    expect(permissions).not.toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
  });

  it("still expands a service role", () => {
    // platform_operator is a service role: it comes from the service table, not the platform role table.
    const permissions = permissionsForAssertedRoles(["platform_operator"]);
    expect(permissions).toContain(PERMISSIONS.RELEASES_READ);
  });

  it("ignores unknown role keys", () => {
    expect(permissionsForAssertedRoles(["not-a-role"])).toEqual([]);
  });
});
