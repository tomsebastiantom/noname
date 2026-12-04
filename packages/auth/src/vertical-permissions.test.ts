import { describe, expect, it } from "vitest";
import { PERMISSIONS } from "./permissions";
import {
  isKnownPermission,
  registeredVerticalRolePermissions,
  registerVerticalManifest,
  type VerticalManifest,
  VerticalManifestError,
  verticalPermissionOwner,
  verticalPermissionsForRoleKeys,
} from "./vertical-permissions";

/**
 * One test per rejection rule (RFC-VERTICAL-PERMISSIONS §2's table), plus the happy path and the seed.
 *
 * Every test uses its own vertical id: registration is process-wide and a manifest may only be
 * registered once, so unique names keep the rules independent without a reset hook that production
 * would never call.
 */

function manifest(id: string, overrides: Partial<VerticalManifest> = {}): VerticalManifest {
  return {
    id,
    permissions: [{ key: `${id}:read`, description: `${id} read access` }],
    roles: { [`${id}:viewer`]: [`${id}:read`] },
    ...overrides,
  };
}

function rejection(run: () => void): VerticalManifestError {
  try {
    run();
  } catch (error) {
    if (error instanceof VerticalManifestError) return error;
    throw error;
  }
  throw new Error("expected the manifest to be rejected");
}

describe("registerVerticalManifest", () => {
  it("registers a well-formed manifest and is idempotent for the same object", () => {
    const commerce = manifest("commerce", {
      permissions: [
        { key: "commerce:orders_view", description: "order read" },
        { key: "commerce:orders_manage", description: "order manage" },
      ],
      roles: {
        "commerce:viewer": ["commerce:orders_view"],
        "commerce:operator": ["commerce:orders_view", "commerce:orders_manage"],
      },
    });
    expect(registerVerticalManifest(commerce)).toBe(commerce);
    expect(registerVerticalManifest(commerce)).toBe(commerce);
  });

  it("rejects a vertical id that is not a namespace", () => {
    const error = rejection(() => registerVerticalManifest(manifest("Shop Admin")));
    expect(error.rule).toBe("manifest-id");
    expect(error.verticalId).toBe("Shop Admin");
  });

  it("rejects a second manifest claiming a registered vertical id", () => {
    registerVerticalManifest(manifest("shipping"));
    const error = rejection(() => registerVerticalManifest(manifest("shipping")));
    expect(error.rule).toBe("duplicate-vertical");
    expect(error.verticalId).toBe("shipping");
  });

  it("rejects a key declared twice by one manifest", () => {
    const error = rejection(() =>
      registerVerticalManifest(
        manifest("dup", {
          permissions: [
            { key: "dup:read", description: "read" },
            { key: "dup:read", description: "read again" },
          ],
        }),
      ),
    );
    expect(error.rule).toBe("duplicate-key");
    expect(error.key).toBe("dup:read");
  });

  it("rejects a key another vertical already owns", () => {
    registerVerticalManifest(manifest("storefront"));
    const error = rejection(() =>
      registerVerticalManifest({
        id: "checkout",
        permissions: [{ key: "storefront:read", description: "borrowed name" }],
        roles: { "checkout:viewer": ["storefront:read"] },
      }),
    );
    // Ownership outranks the namespace rule: the name exists and belongs to someone else.
    expect(error.rule).toBe("vertical-collision");
    expect(error.key).toBe("storefront:read");
    expect(error.message).toContain('vertical "storefront"');
  });

  it("rejects a key outside the vertical's own namespace", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "reports",
        permissions: [{ key: "analytics:read", description: "not mine" }],
        roles: { "reports:viewer": ["analytics:read"] },
      }),
    );
    expect(error.rule).toBe("namespace");
    expect(error.key).toBe("analytics:read");
  });

  it("rejects a key that shadows a core permission", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "flags",
        permissions: [{ key: "flags:write", description: "shadow the kernel" }],
        roles: { "flags:viewer": ["flags:write"] },
      }),
    );
    expect(error.rule).toBe("core-collision");
    expect(error.key).toBe(PERMISSIONS.FLAGS_WRITE);
  });

  it("rejects a role key that is not in the vertical's namespace", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "billing",
        permissions: [{ key: "billing:read", description: "read" }],
        roles: { viewer: ["billing:read"] },
      }),
    );
    expect(error.rule).toBe("role-namespace");
    expect(error.key).toBe("viewer");
  });

  it("rejects a role granting a permission its own manifest does not declare", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "catalog",
        permissions: [{ key: "catalog:read", description: "read" }],
        roles: { "catalog:viewer": ["catalog:read", "catalog:write"] },
      }),
    );
    expect(error.rule).toBe("undeclared-permission");
    expect(error.key).toBe("catalog:write");
  });

  it("rejects a declared permission no role grants", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "tracing",
        permissions: [
          { key: "tracing:read", description: "read" },
          { key: "tracing:write", description: "write" },
        ],
        roles: { "tracing:viewer": ["tracing:read"] },
      }),
    );
    expect(error.rule).toBe("ungranted-permission");
    expect(error.key).toBe("tracing:write");
  });
});

describe("the registered seed", () => {
  it("seeds role -> permissions from the manifest, not from a hand-written list", () => {
    const commerce = manifest("marketplace", {
      permissions: [
        { key: "marketplace:orders_view", description: "order read" },
        { key: "marketplace:orders_manage", description: "order manage" },
      ],
      roles: {
        "marketplace:viewer": ["marketplace:orders_view"],
        "marketplace:operator": ["marketplace:orders_view", "marketplace:orders_manage"],
      },
    });
    registerVerticalManifest(commerce);

    expect(registeredVerticalRolePermissions()["marketplace:viewer"]).toEqual([
      "marketplace:orders_view",
    ]);
    expect(registeredVerticalRolePermissions()["marketplace:operator"]).toEqual([
      "marketplace:orders_view",
      "marketplace:orders_manage",
    ]);
    // The registered table is the manifest's own bundles, so the two cannot disagree.
    expect(registeredVerticalRolePermissions()).toMatchObject(commerce.roles);
  });

  it("resolves a vertical role key to the permissions its manifest grants", () => {
    registerVerticalManifest(
      manifest("delivery", {
        permissions: [
          { key: "delivery:read", description: "read" },
          { key: "delivery:dispatch", description: "dispatch" },
        ],
        roles: { "delivery:driver": ["delivery:dispatch", "delivery:read"] },
      }),
    );
    expect(verticalPermissionsForRoleKeys(["delivery:driver"])).toEqual([
      "delivery:dispatch",
      "delivery:read",
    ]);
    // A platform role contributes nothing, and an unknown key contributes nothing (fail closed).
    expect(verticalPermissionsForRoleKeys(["editor", "delivery:unknown"])).toEqual([]);
  });

  it("knows a declared key and reports its owner, and stays closed for anything else", () => {
    registerVerticalManifest(manifest("payments"));
    expect(isKnownPermission("payments:read")).toBe(true);
    expect(verticalPermissionOwner("payments:read")).toBe("payments");
    expect(isKnownPermission(PERMISSIONS.FLAGS_WRITE)).toBe(true);
    expect(isKnownPermission("payments:write")).toBe(false);
    expect(verticalPermissionOwner("payments:write")).toBeUndefined();
  });
});

describe("the error", () => {
  it("names the vertical, the key and the rule", () => {
    const error = rejection(() =>
      registerVerticalManifest({
        id: "inventory",
        permissions: [{ key: "stock:read", description: "not mine" }],
        roles: { "inventory:viewer": ["stock:read"] },
      }),
    );
    expect(error.rule).toBe("namespace");
    expect(error.message).toContain('"inventory"');
    expect(error.message).toContain('"stock:read"');
    expect(error.message).toContain("(namespace)");
    expect(error.name).toBe("VerticalManifestError");
  });
});
