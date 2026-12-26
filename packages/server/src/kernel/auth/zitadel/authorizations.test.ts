import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eventBus } from "../../runtime/event-bus";
import {
  cachedProjectRoles,
  clearProjectRolesCache,
  PROJECT_ROLES_CHANGED_EVENT,
} from "../service-authorizations";
import { teamRoleAssignments, upsertUserProjectRoles, upsertUserTeamRole } from "./authorizations";

vi.mock("./management", () => ({
  connectRequest: vi.fn(),
}));

import { connectRequest } from "./management";

const connectRequestMock = vi.mocked(connectRequest);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("teamRoleAssignments", () => {
  beforeEach(() => {
    connectRequestMock.mockReset();
  });

  it("maps admin and editor roles for the platform project", async () => {
    connectRequestMock.mockResolvedValue({
      authorizations: [
        {
          id: "auth-1",
          user: { id: "user-admin" },
          project: { id: "proj-1" },
          organization: { id: "org-1" },
          roles: [{ key: "admin" }],
        },
        {
          id: "auth-2",
          user: { id: "user-editor" },
          project: { id: "proj-1" },
          organization: { id: "org-1" },
          roles: [{ key: "editor" }],
        },
        {
          id: "auth-3",
          user: { id: "user-other-org" },
          project: { id: "proj-1" },
          organization: { id: "org-2" },
          roles: [{ key: "admin" }],
        },
      ],
    });

    const map = await teamRoleAssignments("org-1", "proj-1");
    expect(map.get("user-admin")).toBe("admin");
    expect(map.get("user-editor")).toBe("editor");
    expect(map.has("user-other-org")).toBe(false);
  });
});

describe("upsertUserTeamRole", () => {
  beforeEach(() => {
    connectRequestMock.mockReset();
  });

  it("creates authorization when none exists", async () => {
    connectRequestMock.mockResolvedValueOnce({ authorizations: [] });
    connectRequestMock.mockResolvedValueOnce({ id: "auth-new" });

    await upsertUserTeamRole("org-1", "proj-1", "user-1", "editor");

    expect(connectRequestMock).toHaveBeenLastCalledWith(
      "org-1",
      "/zitadel.authorization.v2.AuthorizationService/CreateAuthorization",
      {
        userId: "user-1",
        projectId: "proj-1",
        organizationId: "org-1",
        roleKeys: ["editor"],
      },
    );
  });

  it("updates authorization when one exists", async () => {
    connectRequestMock.mockResolvedValueOnce({
      authorizations: [
        {
          id: "auth-1",
          user: { id: "user-1" },
          project: { id: "proj-1" },
          organization: { id: "org-1" },
          roles: [{ key: "editor" }],
        },
      ],
    });
    connectRequestMock.mockResolvedValueOnce({});

    await upsertUserTeamRole("org-1", "proj-1", "user-1", "admin");

    expect(connectRequestMock).toHaveBeenLastCalledWith(
      "org-1",
      "/zitadel.authorization.v2.AuthorizationService/UpdateAuthorization",
      {
        id: "auth-1",
        roleKeys: ["admin"],
      },
    );
  });
});

describe("upsertUserProjectRoles", () => {
  beforeEach(() => {
    connectRequestMock.mockReset();
  });

  it("sends every role key, because the grant replaces the whole set", async () => {
    // A platform role plus the vertical bundle assigned with it (VER-03 item 7). Sending only the
    // platform role would silently revoke the vertical one on every seed run.
    connectRequestMock.mockResolvedValueOnce({ authorizations: [] });
    connectRequestMock.mockResolvedValueOnce({ id: "auth-new" });

    await upsertUserProjectRoles("org-1", "proj-1", "user-1", ["analyst", "commerce:viewer"]);

    expect(connectRequestMock).toHaveBeenLastCalledWith(
      "org-1",
      "/zitadel.authorization.v2.AuthorizationService/CreateAuthorization",
      {
        userId: "user-1",
        projectId: "proj-1",
        organizationId: "org-1",
        roleKeys: ["analyst", "commerce:viewer"],
      },
    );
  });

  it("keeps the whole set on update too", async () => {
    connectRequestMock.mockResolvedValueOnce({
      authorizations: [
        {
          id: "auth-1",
          user: { id: "user-1" },
          project: { id: "proj-1" },
          organization: { id: "org-1" },
          roles: [{ key: "admin" }],
        },
      ],
    });
    connectRequestMock.mockResolvedValueOnce({});

    await upsertUserProjectRoles("org-1", "proj-1", "user-1", ["admin", "commerce:operator"]);

    expect(connectRequestMock).toHaveBeenLastCalledWith(
      "org-1",
      "/zitadel.authorization.v2.AuthorizationService/UpdateAuthorization",
      {
        id: "auth-1",
        roleKeys: ["admin", "commerce:operator"],
      },
    );
  });
});

describe("project-role cache invalidation after role writes", () => {
  beforeEach(() => {
    connectRequestMock.mockReset();
    clearProjectRolesCache();
  });

  it("evicts the cached project roles once the provider write succeeds", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const list = vi.fn(async () => [{ user: { id: "user-1" }, roles: [{ key: "admin" }] }]);
    await cachedProjectRoles(list, "org-1", "proj-1", "user-1");

    connectRequestMock.mockResolvedValueOnce({
      authorizations: [
        {
          id: "auth-1",
          user: { id: "user-1" },
          project: { id: "proj-1" },
          organization: { id: "org-1" },
          roles: [{ key: "admin" }],
        },
      ],
    });
    connectRequestMock.mockResolvedValueOnce({});

    await upsertUserProjectRoles("org-1", "proj-1", "user-1", ["editor"]);
    await cachedProjectRoles(list, "org-1", "proj-1", "user-1");

    expect(list).toHaveBeenCalledTimes(2);
    // The local eviction alone would hide a missing cross-replica announcement, so pin the publish too.
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(PROJECT_ROLES_CHANGED_EVENT, {
      orgId: "org-1",
      projectId: "proj-1",
      userId: "user-1",
    });
  });

  it("keeps the cached roles when the provider rejects the write", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const list = vi.fn(async () => [{ user: { id: "user-1" }, roles: [{ key: "admin" }] }]);
    await cachedProjectRoles(list, "org-1", "proj-1", "user-1");

    connectRequestMock.mockResolvedValueOnce({ authorizations: [] });
    connectRequestMock.mockRejectedValueOnce(new Error("zitadel unavailable"));

    await expect(upsertUserProjectRoles("org-1", "proj-1", "user-1", ["editor"])).rejects.toThrow(
      "zitadel unavailable",
    );
    await cachedProjectRoles(list, "org-1", "proj-1", "user-1");

    expect(list).toHaveBeenCalledTimes(1);
    expect(publish).not.toHaveBeenCalled();
  });
});
