import { describe, expect, it } from "vitest";
import { deriveEffectiveCapabilities } from "./authority";

const PERMISSION_OF: Record<string, string> = {
  "a.read": "perm.a",
  "b.write": "perm.b",
  "c.apply": "perm.c",
  "d.extra": "perm.d",
};

function permissionOf(capability: string): string | undefined {
  return PERMISSION_OF[capability];
}

describe("run-tree authority derivation", () => {
  it("narrows a child to the intersection and never widens the parent", () => {
    const derived = deriveEffectiveCapabilities({
      parentCapabilities: ["a.read", "b.write", "c.apply"],
      catalogueCapabilities: ["b.write", "c.apply", "d.extra"],
      userPermissions: ["perm.b", "perm.c", "perm.d"],
      channelCapabilities: ["b.write", "c.apply", "d.extra"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: ["b.write", "c.apply"] });
  });

  it("takes the user permission ceiling, not the catalogue, as the default", () => {
    const derived = deriveEffectiveCapabilities({
      grantCapabilities: ["a.read", "b.write", "c.apply"],
      catalogueCapabilities: ["a.read", "b.write", "c.apply"],
      userPermissions: ["perm.a"],
      channelCapabilities: ["a.read", "b.write", "c.apply"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: ["a.read"] });
  });

  it("excludes a capability whose required permission is unknown", () => {
    const derived = deriveEffectiveCapabilities({
      parentCapabilities: ["a.read", "unknown.cap"],
      catalogueCapabilities: ["a.read", "unknown.cap"],
      userPermissions: ["perm.a", "unknown.cap"],
      channelCapabilities: ["a.read", "unknown.cap"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: ["a.read"] });
  });

  it("excludes a capability outside channel exposure", () => {
    const derived = deriveEffectiveCapabilities({
      parentCapabilities: ["a.read", "b.write"],
      catalogueCapabilities: ["a.read", "b.write"],
      userPermissions: ["perm.a", "perm.b"],
      channelCapabilities: ["a.read"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: ["a.read"] });
  });

  it("fails closed when a child has no parent snapshot", () => {
    const derived = deriveEffectiveCapabilities({
      parentCapabilities: null,
      catalogueCapabilities: ["a.read"],
      userPermissions: ["perm.a"],
      channelCapabilities: ["a.read"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: false, reason: "parent_snapshot_missing" });
  });

  it("fails closed when a root has no explicit grant", () => {
    const derived = deriveEffectiveCapabilities({
      catalogueCapabilities: ["a.read"],
      userPermissions: ["perm.a"],
      channelCapabilities: ["a.read"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: false, reason: "root_grant_missing" });
  });

  it("treats an explicit empty root grant as a default-deny external connection", () => {
    const derived = deriveEffectiveCapabilities({
      grantCapabilities: [],
      catalogueCapabilities: ["a.read"],
      userPermissions: ["perm.a"],
      channelCapabilities: ["a.read"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: [] });
  });

  it("is order-independent and de-duplicates the snapshot", () => {
    const derived = deriveEffectiveCapabilities({
      parentCapabilities: ["b.write", "a.read", "a.read"],
      catalogueCapabilities: ["a.read", "b.write"],
      userPermissions: ["perm.b", "perm.a"],
      channelCapabilities: ["b.write", "a.read"],
      permissionOf,
    });
    expect(derived).toEqual({ ok: true, capabilities: ["a.read", "b.write"] });
  });
});
