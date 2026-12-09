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

  it("lets an anonymous reviewer open a share link, its status and its approval (P0)", () => {
    // Before this, every `/api/preview/*` except `/exit` fell through to the JWT gate, so the link a
    // client received always answered 401 at the edge and never reached the origin.
    for (const [method, pathname] of [
      ["GET", "/api/preview/share/abc.DEF"],
      ["GET", "/api/preview/share/abc.DEF/status"],
      ["POST", "/api/preview/share/abc.DEF/approval"],
    ] as const) {
      const policy = policyFor(method, pathname);
      expect(policy?.public, `${method} ${pathname}`).toBe(true);
      expect(policy?.orgFrom, `${method} ${pathname}`).toBe("host");
      expect(policy?.optionalAuth, `${method} ${pathname}`).toBe(false);
    }
  });

  it("keeps the preview session probe public but validates a presented token", () => {
    const policy = policyFor("GET", "/api/preview/session");
    expect(policy?.public).toBe(true);
    expect(policy?.optionalAuth).toBe(true);
    expect(policy?.orgFrom).toBe("host");
  });

  it("keeps editor-only preview routes behind the JWT gate", () => {
    // Minting and sharing are the editor's actions; revocation is too (it needs a bearer the origin
    // checks). Undeclared means "authenticated", which is the intent.
    expect(policyFor("POST", "/api/preview/sessions")).toBeNull();
    expect(policyFor("POST", "/api/preview/shares")).toBeNull();
    expect(policyFor("POST", "/api/preview/share/abc.DEF/revoke")).toBeNull();
  });

  it("anchors the share entry pattern so it cannot swallow a sub-path", () => {
    // A loose `^/api/preview/share/` prefix would make status/approval/revoke all match the entry policy.
    const entry = policyFor("GET", "/api/preview/share/abc.DEF");
    expect(entry?.pattern.test("/api/preview/share/abc.DEF/status")).toBe(false);
    expect(entry?.pattern.test("/api/preview/share/abc.DEF/approval")).toBe(false);
    expect(policyFor("GET", "/api/preview/share/abc.DEF/status")).not.toBe(entry);
  });

  /**
   * G3 (P0-1): the signup surface was never declared, so it fell through to the JWT gate and 401'd at the edge
   * before reaching the API. The policy shape matters as much as the public flag: the org comes from the Host (the
   * platform host resolves to `PLATFORM_ORG_ID`, which is the org that sends the mail) and nothing is stripped (the
   * bodies carry an email and a slug, never an `orgId`).
   */
  it("declares the signup surface public, host-resolved and unstripped", () => {
    for (const [method, pathname] of [
      ["POST", "/api/signup"],
      ["POST", "/api/signup/verify"],
      ["GET", "/api/signup/status"],
      ["POST", "/api/signup/retry"],
      ["GET", "/api/signup/slug"],
    ] as const) {
      const policy = policyFor(method, pathname);
      expect(policy?.public, `${method} ${pathname}`).toBe(true);
      expect(policy?.optionalAuth, `${method} ${pathname}`).toBe(false);
      expect(policy?.orgFrom, `${method} ${pathname}`).toBe("host");
      expect(policy?.stripOrg, `${method} ${pathname}`).toBe("none");
      expect(policy?.forwardSessionId, `${method} ${pathname}`).toBe(false);
    }
  });

  it("keeps every signup pattern exact, so a sub-path is not made public by accident", () => {
    for (const policy of ROUTE_POLICIES.filter((entry) =>
      String(entry.pattern).includes("signup"),
    )) {
      expect(policy.pattern.test("/api/signup/admin")).toBe(false);
      expect(policy.pattern.test("/api/signup/extra/deep")).toBe(false);
    }
  });
});
