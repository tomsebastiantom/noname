import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-ID-01: a permission key is platform-wide and the target org comes from the URL. Applying `assertActingOrg` to three
 * routes fixed three routes; this is what stops the gap reappearing at the next handler.
 *
 * The rule is about **who is acting**, not about the path:
 * - a route that requires an authenticated actor (`requirePermission` and friends) works *inside* a tenant, so it must
 *   prove the caller may act for that tenant;
 * - a route that is the tenant's public entry point (login, registration, password reset, session, OAuth, MFA
 *   enrolment) resolves the tenant from the path precisely because the caller is not authenticated yet — joining the two
 *   there would refuse every signup. Those files are listed, so a new one is a deliberate decision rather than an
 *   oversight.
 */
const ANONYMOUS_ENTRY_POINTS = new Set([
  "account.ts",
  "login.ts",
  "mfa.ts",
  "oauth.ts",
  "session.ts",
]);

const AUTHENTICATED_MARKERS =
  /requirePermission|requireAuthManage|requireScopeOrAuthManage|requireActorPermission/;

describe("acting-org coverage in the auth domain", () => {
  const dir = "packages/server/src/domains/auth/http/routes";

  it("guards every resolution on an authenticated route", () => {
    const offenders: string[] = [];

    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".ts") || entry.endsWith(".test.ts") || entry === "deps.ts") continue;
      const source = readFileSync(join(dir, entry), "utf8");
      const resolutions = (source.match(/resolveRouteOrgId\(/g) ?? []).length;
      if (resolutions === 0) continue;
      if (ANONYMOUS_ENTRY_POINTS.has(entry)) continue;
      if (!AUTHENTICATED_MARKERS.test(source)) {
        offenders.push(
          `${entry}: resolves an org but neither authenticates nor guards — decide which it is`,
        );
        continue;
      }
      const guards = (source.match(/assertActingOrg\(/g) ?? []).length;
      if (guards < resolutions)
        offenders.push(`${entry}: ${resolutions} resolution(s), ${guards} guard(s)`);
    }

    expect(offenders).toEqual([]);
  });

  it("keeps the anonymous entry points to the files that really are public", () => {
    for (const entry of ANONYMOUS_ENTRY_POINTS) {
      const source = readFileSync(join(dir, entry), "utf8");
      // A file that starts requiring a permission is no longer an entry point; it has to be guarded instead.
      expect(AUTHENTICATED_MARKERS.test(source)).toBe(false);
    }
  });
});
