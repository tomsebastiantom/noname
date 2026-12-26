import { PERMISSIONS, registerVerticalManifest } from "@noname/auth";
import { COMMERCE_PERMISSION_KEYS, commerceManifest } from "@noname/verticals/commerce";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cachedProjectRoles: vi.fn(),
  listProjectAuthorizations: vi.fn(),
}));

vi.mock("../../kernel/auth/service-authorizations", () => ({
  cachedProjectRoles: mocks.cachedProjectRoles,
}));
vi.mock("../../kernel/auth/zitadel/authorizations", () => ({
  listProjectAuthorizations: mocks.listProjectAuthorizations,
}));
vi.mock("../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: () => "proj-1",
}));

import { projectAuthorizationPermissions } from "./invoke";

registerVerticalManifest(commerceManifest);

describe("projectAuthorizationPermissions (AR-B1 default live revocation read)", () => {
  beforeEach(() => {
    mocks.cachedProjectRoles.mockReset();
    mocks.listProjectAuthorizations.mockReset();
  });

  it("expands current core and vertical role keys into permissions", async () => {
    mocks.cachedProjectRoles.mockResolvedValue(["analyst", "commerce:viewer"]);

    const permissions = await projectAuthorizationPermissions("org-1", {
      userId: "user-1",
      channel: "internal",
    });

    expect(permissions).toEqual(
      expect.arrayContaining([PERMISSIONS.ANALYTICS_VIEW, COMMERCE_PERMISSION_KEYS.ORDERS_VIEW]),
    );
    // The shared origin grant resolver wraps the project-authorizations port; the read still goes
    // through the one cachedProjectRoles cache with the same (org, project, subject) key.
    expect(mocks.cachedProjectRoles).toHaveBeenCalledWith(
      expect.any(Function),
      "org-1",
      "proj-1",
      "user-1",
    );
  });

  it("throws when the role lookup fails, so the run authority check fails closed", async () => {
    mocks.cachedProjectRoles.mockRejectedValue(new Error("zitadel unavailable"));

    await expect(
      projectAuthorizationPermissions("org-1", { userId: "user-1", channel: "internal" }),
    ).rejects.toThrow("zitadel unavailable");
  });

  it("does not look up roles for a system/agent run with no delegating user", async () => {
    await expect(
      projectAuthorizationPermissions("org-1", {
        agent: { kind: "internal", id: "site_builder" },
        channel: "internal",
      }),
    ).resolves.toEqual([]);
    expect(mocks.cachedProjectRoles).not.toHaveBeenCalled();
  });
});
