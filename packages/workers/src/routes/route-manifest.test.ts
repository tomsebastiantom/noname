import { describe, expect, it } from "vitest";
import {
  forwardsCredential,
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

  it("validates a presented credential on the schema read and the checkout lane", () => {
    expect(prefersOptionalAuth("GET", "/api/edge/schema/yogastore")).toBe(true);
    expect(prefersOptionalAuth("POST", "/api/capabilities/commerce.checkout")).toBe(true);
    expect(prefersOptionalAuth("POST", "/api/capabilities/forms.render")).toBe(false);
    expect(policyFor("POST", "/api/capabilities/forms.render")?.public).toBe(true);
  });

  it("keeps the assertion-only lanes' credential at the edge", () => {
    // The schema read and the preview probe take their identity from the edge-signed assertion, so the bearer stops
    // here. This is the lane shape `optionalAuth` defaults to.
    expect(forwardsCredential("GET", "/api/edge/schema/yogastore")).toBe(false);
    expect(forwardsCredential("GET", "/api/preview/session")).toBe(false);
  });

  it("forwards the credential wherever the origin is its only verifier (E-06)", () => {
    // An authenticated route and a credential-neutral public one both hand the origin what the caller presented.
    expect(forwardsCredential("GET", "/api/documents/page")).toBe(true);
    expect(forwardsCredential("POST", "/api/capabilities/forms.render")).toBe(true);
    expect(forwardsCredential("POST", "/api/mcp")).toBe(true);
    // ...and so must checkout: it admits a guest's publishable key *and* a signed-in owner's token, and the origin's
    // capability gate authorizes the owner by re-verifying that token. Declaring it assertion-only is what made every
    // signed-in checkout answer 401 at the origin (the origin had a user id it could not verify).
    expect(forwardsCredential("POST", "/api/capabilities/commerce.checkout")).toBe(true);
  });

  it("leaves every capability route's credential to the origin", () => {
    // The class rule, not the instance: a capability is authorized at the origin by a publishable key or by the
    // caller's own token, so no capability route may become assertion-only. A future entry that repeats the E-06
    // mistake (public + optionalAuth, no forwardCredential) fails here instead of in a live storefront walk.
    // Read from the declared fields rather than the helper, so the assertion is about the policy and not about the
    // resolver agreeing with itself.
    for (const [method, pathname] of [
      ["POST", "/api/capabilities/commerce.orders.search"],
      ["POST", "/api/capabilities/commerce.checkout"],
      ["POST", "/api/capabilities/forms.render"],
    ] as const) {
      const policy = policyFor(method, pathname);
      expect(policy?.public, `${method} ${pathname}`).toBe(true);
      expect(
        Boolean(policy?.optionalAuth && !policy?.forwardCredential),
        `${method} ${pathname} must not be assertion-only`,
      ).toBe(false);
      expect(forwardsCredential(method, pathname), `${method} ${pathname}`).toBe(true);
    }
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
});
