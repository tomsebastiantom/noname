import { resolveAuthContextFromVerifiedPayload } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionAuthorityOps } from "./session-authority";

/**
 * The projection used to be inline in the `/session` route, so nothing tested it: the HTTP layer decided a caller's authority and the only check was
 * "the JSON still looks right". SRV-ID-05 moved it to the authorization side, and the review's finding was that the move was behaviourally untested.
 *
 * These pin the three facts the wire depends on: the roles a verified token carries, the permissions they expand to (including vertical keys), and the single
 * display role. The resolver is mocked at the package boundary — everything else here is the real code.
 */
vi.mock("@noname/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/auth")>();
  return {
    ...actual,
    resolveAuthContextFromVerifiedPayload: vi.fn(async () => ({
      roles: ["admin", "analyst"],
      permissions: ["flags:write", "content:publish"],
      verticalPermissions: ["commerce:orders_view"],
    })),
    primaryTeamRole: vi.fn((roles: string[]) => roles[0] ?? null),
  };
});

vi.mock("../../../kernel/runtime/zitadel-issuer", () => ({ zitadelIssuer: () => "issuer" }));
vi.mock("../../../kernel/runtime/zitadel-project-id", () => ({
  zitadelProjectIdOrNull: () => "p1",
}));

describe("session authority projection (SRV-ID-05)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the roles the token carries and the single display role", async () => {
    const { projectSessionAuthority } = createSessionAuthorityOps();
    const authority = await projectSessionAuthority({
      userToken: "t",
      payload: {},
      orgId: "org-1",
    });

    expect(authority.roles).toEqual(["admin", "analyst"]);
    expect(authority.teamRole).toBe("admin");
  });

  it("flattens vertical permissions into the permission list, so a vertical key survives the client", async () => {
    // This is the VER-03 item 7 behaviour: the client's own projection reads one list, so a vertical key has to be in it.
    const { projectSessionAuthority } = createSessionAuthorityOps();
    const authority = await projectSessionAuthority({
      userToken: "t",
      payload: {},
      orgId: "org-1",
    });

    expect(authority.permissions).toEqual([
      "flags:write",
      "content:publish",
      "commerce:orders_view",
    ]);
  });

  it("keeps the identity facts out of the authority", async () => {
    // The route merges the two halves; if projection ever returned `userId` it would silently overwrite the identity half.
    const { projectSessionAuthority } = createSessionAuthorityOps();
    const authority = await projectSessionAuthority({
      userToken: "t",
      payload: {},
      orgId: "org-1",
    });

    expect(authority).not.toHaveProperty("userId");
    expect(authority).not.toHaveProperty("mfaEnrolled");
  });

  it("normalizes a storefront-only customer role to a null team role", async () => {
    // `primaryTeamRole` returns "customer", but the DTO's `teamRole` means a **staff** role (the contract's enum is
    // staff-only). Leaking "customer" made `/session` fail to parse for a shopper, so the account page had no identity.
    vi.mocked(resolveAuthContextFromVerifiedPayload).mockResolvedValueOnce({
      roles: ["customer"],
      permissions: ["storefront:view"],
      verticalPermissions: ["commerce:orders_view"],
    } as never);

    const { projectSessionAuthority } = createSessionAuthorityOps();
    const authority = await projectSessionAuthority({
      userToken: "t",
      payload: {},
      orgId: "org-1",
    });

    expect(authority.roles).toEqual(["customer"]);
    expect(authority.teamRole).toBeNull();
    // The permissions are still projected; only the display role is normalized.
    expect(authority.permissions).toContain("storefront:view");
  });

  it("passes the acting org to the resolver so another org's grant cannot leak into the session", async () => {
    const { projectSessionAuthority } = createSessionAuthorityOps();
    await projectSessionAuthority({ userToken: "t", payload: {}, orgId: "org-2" });

    expect(resolveAuthContextFromVerifiedPayload).toHaveBeenCalledWith(
      "t",
      {},
      expect.objectContaining({ actingOrgId: "org-2" }),
    );
  });
});
