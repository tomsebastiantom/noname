import { describe, expect, it } from "vitest";
import { actorHasPermission, intersectAgentPermissions } from "./actors";
import { PERMISSIONS } from "./permissions";
import { registerVerticalManifest } from "./vertical-permissions";

describe("intersectAgentPermissions", () => {
  it("returns draft permissions shared with creator", () => {
    expect(
      intersectAgentPermissions([
        PERMISSIONS.CONTENT_DRAFT_WRITE,
        PERMISSIONS.CONTENT_PUBLISH,
        PERMISSIONS.AUTH_MANAGE,
      ]),
    ).toEqual([PERMISSIONS.CONTENT_DRAFT_WRITE]);
  });

  it("never grants publish or admin to agents", () => {
    expect(
      intersectAgentPermissions(
        [PERMISSIONS.CONTENT_PUBLISH, PERMISSIONS.AUTH_MANAGE],
        [PERMISSIONS.CONTENT_PUBLISH, PERMISSIONS.AUTH_MANAGE],
      ),
    ).toEqual([]);
  });
});

describe("actorHasPermission", () => {
  registerVerticalManifest({
    id: "ledger",
    permissions: [
      { key: "ledger:read", description: "read entries" },
      { key: "ledger:post", description: "post entries" },
    ],
    roles: { "ledger:clerk": ["ledger:read", "ledger:post"] },
  });

  const actor = (verticalPermissions?: readonly "ledger:read"[]) => ({
    type: "human" as const,
    userId: "user-1",
    permissions: [PERMISSIONS.STOREFRONT_VIEW],
    verticalPermissions,
  });

  it("checks a core key against the core set", () => {
    expect(actorHasPermission(actor(), PERMISSIONS.STOREFRONT_VIEW)).toBe(true);
    expect(actorHasPermission(actor(), PERMISSIONS.AUTH_MANAGE)).toBe(false);
  });

  it("checks a vertical key against the vertical set, not the core one", () => {
    expect(actorHasPermission(actor(["ledger:read"]), "ledger:read")).toBe(true);
    // The two vocabularies are separate lists: a vertical key never appears in `permissions`.
    expect(actor(["ledger:read"]).permissions).not.toContain("ledger:read");
    expect(actorHasPermission(actor(), "ledger:read")).toBe(false);
    expect(actorHasPermission(actor(["ledger:read"]), "ledger:post")).toBe(false);
  });
});
