import {
  COMMERCE_PERMISSION_KEYS,
  COMMERCE_ROLE_KEYS,
  commerceManifest,
} from "@noname/verticals/commerce";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The provisioning must actually grant the vertical roles (VER-03 item 7).
 *
 * A test that restates the intended role keys beside the code would model the end state instead of
 * proving it, which is the defect this pack exists to remove. These tests drive `ensureDemoTeamUser`
 * and assert the keys the ZITADEL grant receives; `DEMO_ADMIN_ROLE_KEYS` is the value the admin grant
 * passes, and the bundle behind each key is read from the commerce manifest rather than assumed.
 */

const mocks = vi.hoisted(() => ({
  findUserIdByEmail: vi.fn(async () => "user-1" as string | null),
  upsertUserProjectRoles: vi.fn(async () => undefined),
}));

vi.mock("../../../../server/src/seed", () => ({
  findUserIdByEmail: mocks.findUserIdByEmail,
  loginWithCredentials: vi.fn(),
  registerHumanUser: vi.fn(),
  upsertUserProjectRoles: mocks.upsertUserProjectRoles,
}));

const { DEMO_ADMIN_ROLE_KEYS, demoTeamUserRoleKeys, demoTeamUserSpecs, ensureDemoTeamUser } =
  await import("./demo-users");

const manifestRoleKeys = new Set(Object.keys(commerceManifest.roles));

beforeEach(() => {
  mocks.findUserIdByEmail.mockClear();
  mocks.upsertUserProjectRoles.mockClear();
});

describe("demo role provisioning", () => {
  it("grants the analyst the commerce viewer bundle alongside the platform role", async () => {
    const analyst = demoTeamUserSpecs().find((spec) => spec.role === "analyst");
    expect(analyst).toBeDefined();

    await ensureDemoTeamUser("org-1", "proj-1", analyst!);

    expect(mocks.upsertUserProjectRoles).toHaveBeenCalledWith("org-1", "proj-1", "user-1", [
      "analyst",
      COMMERCE_ROLE_KEYS.VIEWER,
    ]);
    // What the analyst gained: the same permission it held through the kernel role table before VER-03.
    expect(commerceManifest.roles[COMMERCE_ROLE_KEYS.VIEWER]).toContain(
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    );
  });

  it("grants the demo admin the operator bundle, which is what restores order management", () => {
    expect(DEMO_ADMIN_ROLE_KEYS).toEqual(["admin", COMMERCE_ROLE_KEYS.OPERATOR]);
    // Management is the part the kernel used to provide through `ROLE_PERMISSIONS.admin`; the admin
    // grant below is only sufficient because the bundle carries it.
    expect(commerceManifest.roles[COMMERCE_ROLE_KEYS.OPERATOR]).toContain(
      COMMERCE_PERMISSION_KEYS.ORDERS_MANAGE,
    );
    expect(commerceManifest.roles[COMMERCE_ROLE_KEYS.OPERATOR]).toContain(
      COMMERCE_PERMISSION_KEYS.ORDERS_VIEW,
    );
  });

  it("only ever grants vertical role keys the commerce manifest declares", () => {
    const granted = [
      ...demoTeamUserSpecs().flatMap((spec) => spec.verticalRoles ?? []),
      ...DEMO_ADMIN_ROLE_KEYS.slice(1),
    ];
    expect(granted.length).toBeGreaterThan(0);
    for (const roleKey of granted) expect(manifestRoleKeys.has(roleKey)).toBe(true);
  });

  it("leaves every other demo user on its single platform role", () => {
    const others = demoTeamUserSpecs().filter((spec) => spec.role !== "analyst");
    for (const spec of others) {
      expect(spec.verticalRoles).toBeUndefined();
      expect(demoTeamUserRoleKeys(spec)).toEqual([spec.role]);
    }
    expect(demoTeamUserRoleKeys(demoTeamUserSpecs()[0]!)).toHaveLength(1);
  });
});
