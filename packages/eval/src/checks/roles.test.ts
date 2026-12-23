import "./test-timeout";
import {
  expandPermissionsFromKeys,
  registerVerticalManifest,
  verticalPermissionsForRoleKeys,
} from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";
import { describe, expect, it } from "vitest";
import { evaluateChecks } from "../index";
import type { CheckContext, EvalClient } from "../types";
import { actionChecks } from "./actions";

registerVerticalManifest(commerceManifest);

const roleCheck = actionChecks.filter((check) => check.meta.id === "M2.roles");

/**
 * The role map the API returns, rebuilt here from the same two sources the server uses (VER-03 item 7):
 * a platform role's core bundle plus the vertical bundle assigned alongside it. After the kernel's
 * commerce block moved into the commerce manifest, `analyst` no longer carries `commerce:orders_view`
 * itself — the provisioning pairs the analyst role with `commerce:viewer`, and this fixture models that.
 */
function audiencePermissions(role: string, verticalRole: string): string[] {
  return [...expandPermissionsFromKeys([role]), ...verticalPermissionsForRoleKeys([verticalRole])];
}

function clientWithRoles(roles: Record<string, string[]> | null): EvalClient {
  return {
    async getJson<T>() {
      return { ok: true as const, data: { data: { roles } } as T };
    },
  };
}

function context(roles: Record<string, string[]> | null): CheckContext {
  return {
    client: clientWithRoles(roles),
    tenantSlug: "yogastore",
    stateMachinesDir: "",
    maxRoutes: 20,
    canReadDefinitions: false,
  };
}

describe("M2.roles", () => {
  it("passes when the audience role holds the permission", async () => {
    const result = await evaluateChecks(
      roleCheck,
      context({ admin: audiencePermissions("admin", "commerce:operator") }),
    );

    expect(result.passed).toBe(true);
    expect(result.checks[0]).toMatchObject({ id: "M2.roles", status: "pass", level: "error" });
  });

  it("passes for an analyst once the commerce:viewer bundle is assigned alongside it", async () => {
    // Nothing in the kernel grants an analyst order read access any more; the vertical role does.
    const result = await evaluateChecks(
      roleCheck,
      context({ analyst: audiencePermissions("analyst", "commerce:viewer") }),
    );

    expect(result.passed).toBe(true);
    expect(result.checks[0]).toMatchObject({ id: "M2.roles", status: "pass", level: "error" });
  });

  it("fails for an analyst that has the platform role but not the vertical bundle", async () => {
    const result = await evaluateChecks(
      roleCheck,
      context({ analyst: expandPermissionsFromKeys(["analyst"]) }),
    );

    expect(result.passed).toBe(false);
    expect(result.checks[0]?.detail).toContain("commerce:orders_view");
  });

  it("fails when an audience role is present but does not hold the permission", async () => {
    // editor is in the audience of the orders views but grants nothing here.
    const result = await evaluateChecks(roleCheck, context({ editor: [] }));

    expect(result.passed).toBe(false);
    expect(result.checks[0]).toMatchObject({ id: "M2.roles", status: "fail", level: "error" });
    expect(result.checks[0]?.detail).toContain("commerce:orders_view");
  });

  it("skips — never passes — when role data is unavailable", async () => {
    const result = await evaluateChecks(roleCheck, context(null));

    expect(result.checks[0]).toMatchObject({ id: "M2.roles", status: "skip", level: "error" });
    expect(result.counts.unverified).toBe(1);
    expect(result.passed).toBe(false);
  });

  it("skips when the tenant has none of the declared audience roles", async () => {
    // flags_manager is not in any action audience.
    const result = await evaluateChecks(
      roleCheck,
      context({ flags_manager: expandPermissionsFromKeys(["flags_manager"]) }),
    );

    expect(result.checks[0]).toMatchObject({ id: "M2.roles", status: "skip", level: "error" });
  });
});
