import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../../errors/domain-error";

vi.mock("@noname/auth/service-account", () => ({
  requestServiceAccountToken: async () => ({
    ok: true,
    accessToken: "management-token",
    expiresIn: 3600,
    tokenType: "Bearer",
  }),
}));

import { upsertUserProjectRoles, upsertUserTeamRole } from "./authorizations";
import { resetManagementTokenCache } from "./management";

/**
 * Role change/remove-role go through the Connect API (not v2/management). A definitive 4xx from that path must
 * carry its upstream status on the typed error so the lifecycle classifier can retire the attempt instead of leaving
 * the target blocked on a pending intent (D-021 final delta P2).
 */
describe("project-role writes preserve Connect upstream status", () => {
  const authorization = {
    id: "auth-1",
    project: { id: "proj-1" },
    organization: { id: "org-1" },
    user: { id: "user-1" },
    roles: [{ key: "editor" }],
  };

  beforeEach(() => {
    process.env.ZITADEL_MACHINE_KEY_JSON = JSON.stringify({
      keyId: "kid-1",
      userId: "sa-user-1",
      key: "not-used-by-the-mock",
    });
    resetManagementTokenCache();
  });

  afterEach(() => {
    process.env.ZITADEL_MACHINE_KEY_JSON = undefined;
    vi.unstubAllGlobals();
  });

  it("keeps the 400 status on a role-change CreateAuthorization rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/ListAuthorizations")) {
          return Response.json({ authorizations: [] });
        }
        return Response.json({ code: 7, message: "Role not found" }, { status: 400 });
      }),
    );

    const error = await upsertUserTeamRole("org-1", "proj-1", "user-1", "publisher").catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).details).toEqual({ status: 400, code: 7 });
  });

  it("keeps the 412 status on a remove-role UpdateAuthorization rejection", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).endsWith("/ListAuthorizations")) {
          return Response.json({ authorizations: [authorization] });
        }
        return Response.json({ code: 9, message: "precondition failed" }, { status: 412 });
      }),
    );

    const error = await upsertUserProjectRoles("org-1", "proj-1", "user-1", []).catch(
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableError);
    expect((error as ServiceUnavailableError).details).toEqual({ status: 412, code: 9 });
  });
});
