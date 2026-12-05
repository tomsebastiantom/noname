import { PERMISSIONS, registerVerticalManifest } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  permissionsForAssertedRoles,
  permissionsForAssertedRolesWithVerticals,
} from "./schema-permissions";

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

describe("permissionsForAssertedRolesWithVerticals", () => {
  registerVerticalManifest({
    id: "shop",
    permissions: [{ key: "shop:orders_view", description: "read orders" }],
    roles: { "shop:operator": ["shop:orders_view"] },
  });

  it("keeps a vertical role's permission when the edge asserts it", () => {
    // The admin shell's `orders` nav and OrdersAdmin panel are declared against the vertical key. An asserted
    // `shop:operator` that expands only kernel roles projects the whole panel away for an authorized admin.
    const permissions = permissionsForAssertedRolesWithVerticals(["admin", "shop:operator"]);
    expect(permissions).toContain(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(permissions).toContain("shop:orders_view");
  });

  it("does not invent a vertical permission without the role", () => {
    expect(permissionsForAssertedRolesWithVerticals(["admin"])).not.toContain("shop:orders_view");
  });
});
