import { describe, expect, it } from "vitest";
import {
  isResolveSlugRoute,
  policyFor,
  prefersOptionalAuth,
  ROUTE_POLICIES,
} from "./route-manifest";

/**
 * WRK-05: four tables answered "what is this path" independently. The manifest is now the only answer, and these
 * guards keep it internally consistent so a new route cannot be half-declared.
 */
describe("route manifest", () => {
  it("anchors every pattern", () => {
    for (const policy of ROUTE_POLICIES) {
      expect(policy.pattern.source.startsWith("^"), String(policy.pattern)).toBe(true);
      expect(policy.pattern.source.endsWith("$"), String(policy.pattern)).toBe(true);
    }
  });

  it("gives every path-org route a siteId capture", () => {
    for (const policy of ROUTE_POLICIES) {
      if (policy.orgFrom !== "path") continue;
      expect(policy.pattern.source, String(policy.pattern)).toContain("(?<siteId>");
    }
  });

  it("only strips an org from public routes that take it from the Host", () => {
    for (const policy of ROUTE_POLICIES) {
      if (policy.stripOrg === "none") continue;
      expect(policy.public, String(policy.pattern)).toBe(true);
      expect(policy.orgFrom, String(policy.pattern)).toBe("host");
    }
  });

  it("marks exactly the slug-resolution entry point", () => {
    expect(isResolveSlugRoute("/api/tenants/resolve/yogastore")).toBe(true);
    expect(isResolveSlugRoute("/api/tenants/yogastore/bootstrap")).toBe(false);
  });

  it("keeps optional auth to the schema read and checkout", () => {
    expect(prefersOptionalAuth("GET", "/api/edge/schema/yogastore")).toBe(true);
    expect(prefersOptionalAuth("POST", "/api/capabilities/commerce.checkout")).toBe(true);
    expect(prefersOptionalAuth("POST", "/api/capabilities/forms.render")).toBe(false);
    expect(policyFor("POST", "/api/capabilities/forms.render")?.public).toBe(true);
  });

  it("resolves org from the path for tenant routes and from the Host for SDK ingest", () => {
    expect(policyFor("GET", "/api/edge/schema/yogastore")?.orgFrom).toBe("path");
    expect(policyFor("GET", "/api/tenants/yogastore/bootstrap")?.orgFrom).toBe("path");
    expect(policyFor("POST", "/api/analytics/track")?.orgFrom).toBe("host");
    expect(policyFor("POST", "/api/analytics/track")?.stripOrg).toBe("body");
    expect(policyFor("GET", "/api/flags/stream")?.stripOrg).toBe("query");
  });

  it("returns null for routes that are not declared (authenticated by default)", () => {
    expect(policyFor("GET", "/api/documents/content-types")).toBeNull();
    expect(policyFor("POST", "/api/documents/content-types")).toBeNull();
  });
});
