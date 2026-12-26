import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The ZITADEL v2 lifecycle calls, as mappings (L57).
 *
 * What is worth pinning here is the exact method and path per action, and the one normalisation that matters: removing
 * a TOTP factor that is already gone is `false`, not a 503. Shapes are taken from the v2 UserService proto:
 * `POST /v2/users/{id}/deactivate`, `POST …/reactivate`, `DELETE …/totp`, `PATCH /v2/users/{id}` with
 * `{ human: { profile: { displayName } } }`.
 */
const v2Request = vi.fn();
const v2RequestAllowingNotFound = vi.fn();

vi.mock("../../../../kernel/auth/zitadel/management", () => ({
  getManagementToken: vi.fn(async () => "token"),
  v2Request: (...args: unknown[]) => v2Request(...args),
  v2RequestAllowingNotFound: (...args: unknown[]) => v2RequestAllowingNotFound(...args),
}));

const { deactivateUser, reactivateUser, removeTotpFactor, unlockUser, updateUserDisplayName } =
  await import("./users");

describe("ZITADEL v2 lifecycle adapter", () => {
  beforeEach(() => {
    v2Request.mockReset();
    v2RequestAllowingNotFound.mockReset();
    v2Request.mockResolvedValue({});
    v2RequestAllowingNotFound.mockResolvedValue({});
  });

  it("deactivates with POST /users/{id}/deactivate", async () => {
    await deactivateUser("org-1", "user-1");
    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/deactivate");
  });

  it("reactivates with POST /users/{id}/reactivate", async () => {
    await reactivateUser("org-1", "user-1");
    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/reactivate");
  });

  it("unlocks with POST /users/{id}/unlock", async () => {
    await unlockUser("org-1", "user-1");
    expect(v2Request).toHaveBeenCalledWith("org-1", "POST", "/users/user-1/unlock");
  });

  it("removes the TOTP factor with DELETE /users/{id}/totp and reports a removal", async () => {
    v2RequestAllowingNotFound.mockResolvedValueOnce({ details: { sequence: 2 } });
    await expect(removeTotpFactor("org-1", "user-1")).resolves.toBe(true);
    expect(v2RequestAllowingNotFound).toHaveBeenCalledWith("org-1", "DELETE", "/users/user-1/totp");
  });

  it("normalises an already-absent TOTP factor to false", async () => {
    v2RequestAllowingNotFound.mockResolvedValueOnce(null);
    await expect(removeTotpFactor("org-1", "user-1")).resolves.toBe(false);
  });

  it("updates the display name with PATCH /users/{id} and a partial human profile", async () => {
    await updateUserDisplayName("org-1", "user-1", "  Ada Lovelace  ");
    expect(v2Request).toHaveBeenCalledWith("org-1", "PATCH", "/users/user-1", {
      human: { profile: { displayName: "Ada Lovelace" } },
    });
  });
});
