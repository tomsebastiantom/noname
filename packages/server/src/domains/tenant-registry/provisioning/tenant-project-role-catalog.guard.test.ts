import { readFileSync } from "node:fs";
import { PLATFORM_ROLES } from "@noname/auth";
import { COMMERCE_ROLE_KEYS } from "@noname/verticals/commerce";
import { ALL_VERTICAL_MANIFESTS } from "@noname/verticals/manifests";
import { describe, expect, it } from "vitest";

/**
 * B1/D3 guard — one tenant project-role catalog, one source of truth.
 *
 * A tenant org's users can only hold project roles that the tenant's project grant carries (ZITADEL
 * rejects the rest with `Errors.Project.Role.NotFound`, live probe 2026-12-24). The catalog is
 * `PLATFORM_ROLES` + every declared vertical role key (`ALL_VERTICAL_MANIFESTS[].roles`) + `eval_reader`;
 * platform-only roles (`platform_operator`, `eval_operator`) stay on the platform project.
 *
 * `@noname/auth` owns the pure rule but cannot import `@noname/verticals` (verticals depends on auth);
 * the server service and `scripts/init/zitadel-oidc.ts` both compose it with the manifests. This guard
 * asserts the concrete catalog equals that composition and that the init script no longer keeps a second
 * hand-maintained list. New exports are read through dynamic imports so a run against the parent fails on
 * the assertions (the feature is absent), not on a module-load error.
 */
const verticalRoleKeys = ALL_VERTICAL_MANIFESTS.flatMap((manifest) => Object.keys(manifest.roles));
const expectedCatalog = [...new Set([...PLATFORM_ROLES, ...verticalRoleKeys, "eval_reader"])];
const platformOnly = ["platform_operator", "eval_operator"];

const initScript = readFileSync(
  new URL("../../../../../../scripts/init/zitadel-oidc.ts", import.meta.url),
  "utf8",
);

describe("tenant project-role catalog (B1/D3)", () => {
  it("builds the concrete catalog from PLATFORM_ROLES + every manifest role key + eval_reader", async () => {
    const auth = await import("@noname/auth");
    const built = auth.tenantProjectRoleKeys?.(verticalRoleKeys);

    expect(built).toEqual(expectedCatalog);
    // Nothing declared may be dropped; the service role is present.
    for (const key of verticalRoleKeys) expect(built).toContain(key);
    expect(built).toContain("eval_reader");
  });

  it("excludes every platform-only role from the tenant grant", async () => {
    const auth = await import("@noname/auth");
    const built = auth.tenantProjectRoleKeys?.(verticalRoleKeys) ?? [];

    for (const key of platformOnly) {
      expect(PLATFORM_ROLES as readonly string[]).not.toContain(key);
      expect(built).not.toContain(key);
    }
    expect(auth.PLATFORM_ONLY_PROJECT_ROLE_KEYS).toEqual(platformOnly);
    // The tenant service-role list is the only service role a tenant grant carries.
    expect(auth.TENANT_SERVICE_ROLE_KEYS).toEqual(["eval_reader"]);
  });

  it("uses that same catalog in the provisioning service (identity + invite)", async () => {
    const service = await import("./service");

    expect(service.TENANT_PROJECT_ROLE_KEYS).toEqual(expectedCatalog);
    for (const key of platformOnly) expect(service.TENANT_PROJECT_ROLE_KEYS).not.toContain(key);
  });

  it("derives project roles in init:zitadel from the shared catalog instead of a second list", () => {
    // The script imports the helper and composes it with the one vertical manifest list.
    expect(initScript).toMatch(/import \{[^}]*tenantProjectRoleKeys[^}]*\} from "@noname\/auth"/);
    // Role labels/groups use the same shared derivation as provisioning's role-ensure (review P3-2):
    // no local label function and no `roleKey: "<literal>"` role list in the script.
    expect(initScript).toMatch(/tenantProjectRoleSpec/);
    expect(initScript).not.toMatch(/function projectRoleSpec/);
    expect(initScript).toMatch(/import \{[^}]*ALL_VERTICAL_MANIFESTS[^}]*\}/);
    expect(initScript).toMatch(/tenantProjectRoleKeys\(\s*ALL_VERTICAL_MANIFESTS\.flatMap\(/);

    // No homegrown list: the old `PLATFORM_PROJECT_ROLES` and its hand-written role specs are gone.
    expect(initScript).not.toContain("PLATFORM_PROJECT_ROLES");
    expect(initScript).not.toMatch(/roleKey:\s*["']/);
    // App-creation behaviour is left alone (the role list is the only thing that became catalog-derived).
    expect(initScript).toContain("ApplicationService/CreateApplication");
    expect(initScript).toContain("ProjectService/AddProjectRole");
  });

  it("gives the first admin the demo admin's roles, all tenant-grantable", async () => {
    const auth = await import("@noname/auth");
    const built = auth.tenantProjectRoleKeys?.(verticalRoleKeys) ?? [];

    // D4: first admin = `admin` + the default vertical operator bundle, matching DEMO_ADMIN_ROLE_KEYS.
    expect(auth.FIRST_ADMIN_ROLE_KEYS).toEqual(["admin", COMMERCE_ROLE_KEYS.OPERATOR]);
    for (const key of auth.FIRST_ADMIN_ROLE_KEYS ?? []) expect(built).toContain(key);
  });
});
