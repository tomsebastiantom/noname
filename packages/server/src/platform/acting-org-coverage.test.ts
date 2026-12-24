import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-ID-01: a permission key is platform-wide and the target org comes from the URL. Guarding three routes fixed three
 * routes; this checks the **rule** across the whole server.
 *
 * A route that requires an authenticated actor works *inside* a tenant, so it must prove the caller may act for that
 * tenant. A route that is a tenant's public entry point resolves the tenant from the path precisely because the caller
 * is not authenticated yet — joining there would refuse every signup — so those files are listed explicitly, and a new
 * one is a deliberate decision rather than an oversight.
 */
const ANONYMOUS_ENTRY_POINTS = new Set([
  "domains/auth/http/routes/account.ts",
  "domains/auth/http/routes/login.ts",
  "domains/auth/http/routes/mfa.ts",
  "domains/auth/http/routes/oauth.ts",
  "domains/auth/http/routes/session.ts",
  "domains/tenant/http/routes/bootstrap.ts",
]);

const AUTHENTICATED_MARKERS =
  /requirePermission|requireAuthManage|requireScopeOrAuthManage|requireHumanPermission|requireActorPermission|denyUnless|requireOrgLlmActor|requireOrgHuman/;

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry).split("\\").join("/");
    if (statSync(path).isDirectory()) {
      out.push(...routeFiles(path));
      continue;
    }
    // Most domains keep route modules under a `routes/` directory; the LLM domain's two routers
    // live directly under `domains/llm/http/` (`routes.ts`, `platform-routes.ts`), so both shapes
    // are scanned (review round 1 finding 7).
    if (
      path.endsWith(".ts") &&
      !path.endsWith(".test.ts") &&
      (path.includes("/routes/") || path.includes("/http/"))
    ) {
      out.push(path);
    }
  }
  return out;
}

describe("acting-org coverage", () => {
  it("guards every resolution on an authenticated route", () => {
    const offenders: string[] = [];

    for (const file of routeFiles("packages/server/src/domains")) {
      const relative = file.replace("packages/server/src/", "");
      const source = readFileSync(file, "utf8");
      const resolutions = (source.match(/resolveRouteOrgId\(/g) ?? []).length;
      if (resolutions === 0) continue;
      if (ANONYMOUS_ENTRY_POINTS.has(relative)) continue;
      if (!AUTHENTICATED_MARKERS.test(source)) {
        offenders.push(`${relative}: resolves an org but neither authenticates nor guards`);
        continue;
      }
      const guards = (source.match(/assertActingOrg\(/g) ?? []).length;
      if (guards < resolutions) {
        offenders.push(`${relative}: ${resolutions} resolution(s), ${guards} guard(s)`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps the anonymous list to files that really are public", () => {
    for (const relative of ANONYMOUS_ENTRY_POINTS) {
      const source = readFileSync(join("packages/server/src", relative), "utf8");
      expect(AUTHENTICATED_MARKERS.test(source)).toBe(false);
    }
  });

  it("scans the LLM org router that lives under domains/llm/http (not a routes/ directory)", () => {
    const scanned = routeFiles("packages/server/src/domains");
    expect(scanned).toContain("packages/server/src/domains/llm/http/routes.ts");
    expect(scanned).toContain("packages/server/src/domains/llm/http/platform-routes.ts");
  });
});
