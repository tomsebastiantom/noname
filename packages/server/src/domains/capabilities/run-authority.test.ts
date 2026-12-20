import { describe, expect, it } from "vitest";
import { deriveEffectiveCapabilities } from "../run-tree/authority";
import { createCapabilityRegistry } from "./registry";
import { capabilityRunAuthority } from "./run-authority";

const handler = async () => ({ ok: true });

function registry() {
  return createCapabilityRegistry([
    {
      name: "a.read",
      registration: {
        kind: "query",
        handler,
        permission: "perm.a" as never,
        effect: "read",
        exposure: "internal",
      },
    },
    {
      name: "b.write",
      registration: {
        kind: "command",
        handler,
        permission: "perm.b" as never,
        effect: "apply",
        exposure: "external",
      },
    },
    {
      name: "c.apply",
      registration: {
        kind: "command",
        handler,
        permission: "perm.c" as never,
        effect: "apply",
        exposure: "public",
      },
    },
    {
      name: "d.extra",
      registration: {
        kind: "query",
        handler,
        permission: "perm.d" as never,
        exposure: "external",
      },
    },
    {
      name: "e.unmapped",
      registration: { kind: "query", handler },
    },
  ]);
}

const permissions = ["perm.a", "perm.b", "perm.c", "perm.d"];

describe("capability run authority (AR-B1)", () => {
  it("builds root authority from the registry, current permissions and channel", () => {
    const catalog = registry();
    const authority = capabilityRunAuthority(catalog, {
      permissions,
      channel: "internal",
    });

    expect(authority.grantCapabilities).toEqual(catalog.names());
    expect(authority.catalogueCapabilities).toEqual(catalog.names());
    expect(authority.userPermissions).toEqual(permissions);
    expect(authority.channelCapabilities).toEqual([
      "a.read",
      "b.write",
      "c.apply",
      "d.extra",
      "e.unmapped",
    ]);
    expect(authority.permissionOf("a.read")).toBe("perm.a");
    expect(authority.permissionOf("e.unmapped")).toBeNull();
    expect(authority.permissionOf("not.registered")).toBeNull();
  });

  it("keeps an internal-only capability out of the external channels", () => {
    const catalog = registry();
    for (const channel of ["mcp", "http"] as const) {
      const authority = capabilityRunAuthority(catalog, { permissions, channel });
      expect(authority.channelCapabilities).not.toContain("a.read");
      expect(authority.channelCapabilities).toEqual([
        "b.write",
        "c.apply",
        "d.extra",
        "e.unmapped",
      ]);
    }
  });

  it("intersects the real user permissions and excludes an unmapped capability", () => {
    const catalog = registry();
    const authority = capabilityRunAuthority(catalog, {
      permissions: ["perm.a", "perm.b", "perm.c"],
      channel: "internal",
    });
    const effective = deriveEffectiveCapabilities({
      grantCapabilities: authority.grantCapabilities,
      catalogueCapabilities: authority.catalogueCapabilities,
      userPermissions: authority.userPermissions,
      channelCapabilities: authority.channelCapabilities,
      permissionOf: authority.permissionOf,
    });

    expect(effective).toEqual({ ok: true, capabilities: ["a.read", "b.write", "c.apply"] });
  });

  it("honours the channel exposure through the shared intersection", () => {
    const catalog = registry();
    const authority = capabilityRunAuthority(catalog, { permissions, channel: "mcp" });
    const effective = deriveEffectiveCapabilities({
      grantCapabilities: authority.grantCapabilities,
      catalogueCapabilities: authority.catalogueCapabilities,
      userPermissions: authority.userPermissions,
      channelCapabilities: authority.channelCapabilities,
      permissionOf: authority.permissionOf,
    });

    expect(effective).toEqual({
      ok: true,
      capabilities: ["b.write", "c.apply", "d.extra"],
    });
  });
});
