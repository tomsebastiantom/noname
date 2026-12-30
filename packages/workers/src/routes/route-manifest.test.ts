import { describe, expect, it } from "vitest";
import {
  AVATAR_UPLOAD_BODY_LIMIT_BYTES,
  avatarUploadBodyDecision,
  forwardsCredential,
  isResolveSlugRoute,
  policyFor,
  prefersOptionalAuth,
  ROUTE_POLICIES,
  type RoutePolicy,
  siteIdFromPolicy,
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
    // caller's own token, so no capability route may become assertion-only. The guard iterates the manifest, because a
    // recurrence would arrive as a *new* entry — the one way to add a capability lane is another policy here, and a
    // hand-picked list of path names would keep passing while it broke the same way (E-06 round-1 review P1-1).
    //
    // A capability policy is found by behaviour (its pattern matches a capability path) or by name (its source says
    // `capabilities`), so both the generic `[^/]+` lane and an exact per-capability lane are covered.
    const CAPABILITY_PROBE = "/api/capabilities/commerce.orders.search";
    /** The one shape that is forbidden on a capability lane — the recurrence E-06 was. */
    const assertionOnly = (policy: RoutePolicy): boolean =>
      Boolean(policy.public && policy.optionalAuth && !policy.forwardCredential);
    const capabilityPolicies = ROUTE_POLICIES.filter(
      (policy) =>
        policy.pattern.test(CAPABILITY_PROBE) || policy.pattern.source.includes("capabilities"),
    );
    // The probe must actually hit the **generic** `[^/]+` lane, not merely some exact entry: otherwise a future exact
    // per-capability policy could satisfy the count while the generic lane went unchecked.
    expect(capabilityPolicies.length).toBeGreaterThanOrEqual(2);
    const genericLane = policyFor("POST", CAPABILITY_PROBE);
    expect(genericLane?.pattern.test("/api/capabilities/some.other.capability")).toBe(true);
    expect(genericLane?.pattern.test("/api/capabilities/commerce.checkout")).toBe(true);
    // ...and the predicate must flag the shape it forbids, so a filter change cannot make the loop pass by itself.
    expect(
      assertionOnly({
        method: "POST",
        pattern: /^\/api\/capabilities\/regressed$/,
        public: true,
        optionalAuth: true,
        orgFrom: "host",
        stripOrg: "none",
        resolveSlug: false,
      }),
    ).toBe(true);

    for (const policy of capabilityPolicies) {
      const label = `${policy.method} ${String(policy.pattern)}`;
      // No "must be public" assertion: an authenticated capability lane is legitimate (and forwards by default, since
      // `optionalAuth` is false). `assertionOnly` already carries `public`, so the forbidden shape is the only rule here.
      expect(assertionOnly(policy), `${label} must not be assertion-only`).toBe(false);
    }

    // ...and the concrete lanes the decision names, resolved end to end through the one resolver.
    for (const [method, pathname] of [
      ["POST", CAPABILITY_PROBE],
      ["POST", "/api/capabilities/commerce.checkout"],
      ["POST", "/api/capabilities/forms.render"],
    ] as const) {
      expect(policyFor(method, pathname)?.public, `${method} ${pathname}`).toBe(true);
      expect(forwardsCredential(method, pathname), `${method} ${pathname}`).toBe(true);
    }
  });

  it("resolves org from the path for tenant routes and from the Host for SDK ingest", () => {
    expect(policyFor("GET", "/api/edge/schema/yogastore")?.orgFrom).toBe("path");
    expect(policyFor("GET", "/api/tenants/yogastore/bootstrap")?.orgFrom).toBe("path");
    expect(policyFor("POST", "/api/analytics/track")?.orgFrom).toBe("host");
    expect(policyFor("POST", "/api/analytics/track")?.stripOrg).toBe("body");
    expect(policyFor("POST", "/api/analytics/spans")?.orgFrom).toBe("host");
    expect(policyFor("POST", "/api/analytics/spans")?.stripOrg).toBe("body");
    expect(policyFor("GET", "/api/flags/stream")?.stripOrg).toBe("query");
  });

  it("validates a presented bearer on browser ingest so the actor can be asserted", () => {
    for (const pathname of [
      "/api/analytics/track",
      "/api/analytics/error",
      "/api/analytics/replay",
      "/api/analytics/spans",
    ]) {
      const policy = policyFor("POST", pathname);
      expect(policy?.public, pathname).toBe(true);
      expect(policy?.optionalAuth, pathname).toBe(true);
      expect(policy?.anonymousOnInvalidCredential, pathname).toBe(true);
      // Identity crosses as the signed edge assertion; the origin's public ingest routes do not
      // re-verify the bearer themselves.
      expect(forwardsCredential("POST", pathname), pathname).toBe(false);
    }
  });

  it("returns null for routes that are not declared (authenticated by default)", () => {
    expect(policyFor("GET", "/api/documents/content-types")).toBeNull();
    expect(policyFor("POST", "/api/documents/content-types")).toBeNull();
  });

  it("mirrors the avatar upload cap at the edge: refuse an oversized declared length, pass a sane one on", () => {
    const path = "/api/auth/yogastore/me/avatar";
    expect(AVATAR_UPLOAD_BODY_LIMIT_BYTES).toBe(5 * 1024 * 1024 + 64 * 1024);
    expect(avatarUploadBodyDecision("POST", path, undefined)).toEqual({ kind: "none" });
    expect(avatarUploadBodyDecision("POST", path, "not-a-number")).toEqual({ kind: "none" });
    expect(avatarUploadBodyDecision("POST", path, "1048576")).toEqual({
      kind: "declared",
      declaredBytes: 1_048_576,
    });
    expect(avatarUploadBodyDecision("POST", path, String(6 * 1024 * 1024))).toEqual({
      kind: "too_large",
      declaredBytes: 6 * 1024 * 1024,
    });
    // Only the upload; other methods and the read/delete paths are untouched.
    expect(avatarUploadBodyDecision("PUT", path, "99999999")).toEqual({ kind: "none" });
    expect(avatarUploadBodyDecision("DELETE", path, "99999999")).toEqual({ kind: "none" });
    expect(
      avatarUploadBodyDecision("POST", "/api/auth/yogastore/users/user-1/avatar", "99999999"),
    ).toEqual({ kind: "none" });
    expect(
      avatarUploadBodyDecision("POST", "/api/auth/yogastore/me/avatar/extra", "99999999"),
    ).toEqual({ kind: "none" });
  });

  it("lets an anonymous avatar read reach the origin, which owns the visibility policy (L60)", () => {
    // A tenant that chose `public` must serve avatars without a session. If the edge fell through to the authenticated
    // default, the origin would never be asked and a public avatar would 401 at the edge. A presented token still
    // validates and is forwarded, because the origin is the authority for team mode.
    const policy = policyFor("GET", "/api/auth/yogastore/users/user-1/avatar");
    expect(policy?.public).toBe(true);
    expect(policy?.optionalAuth).toBe(true);
    expect(policy?.forwardCredential).toBe(true);
    expect(policy?.orgFrom).toBe("path");
    expect(policy?.stripOrg).toBe("none");
    expect(siteIdFromPolicy(policy!, "/api/auth/yogastore/users/user-1/avatar")).toBe("yogastore");
    expect(forwardsCredential("GET", "/api/auth/yogastore/users/user-1/avatar")).toBe(true);
    // Exact: the upload/delete routes and a deeper path stay authenticated.
    expect(policyFor("POST", "/api/auth/yogastore/me/avatar")).toBeNull();
    expect(policyFor("DELETE", "/api/auth/yogastore/me/avatar")).toBeNull();
    expect(policyFor("GET", "/api/auth/yogastore/users/user-1/avatar/extra")).toBeNull();
    expect(policy?.pattern.test("/api/auth/yogastore/users/user-1/avatar?v=v1")).toBe(false);
  });

  it("declares the per-site redirect map read public and path-resolved (F4 D7 / L44)", () => {
    // The edge fetches a site's published map before answering a request. A redirect is storefront data, so the
    // caller is anonymous and the tenant comes from the path — the same shape as the schema read beside it.
    const policy = policyFor("GET", "/api/edge/redirects/yogastore");
    expect(policy?.public).toBe(true);
    expect(policy?.optionalAuth).toBe(true);
    expect(policy?.orgFrom).toBe("path");
    expect(policy?.stripOrg).toBe("none");
    expect(siteIdFromPolicy(policy!, "/api/edge/redirects/yogastore")).toBe("yogastore");
    // Exact: a deeper path must not be made public by a prefix pattern.
    expect(policyFor("GET", "/api/edge/redirects/yogastore/rules")).toBeNull();
    expect(policyFor("POST", "/api/edge/redirects/yogastore")).toBeNull();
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

  it("marks only credential/session auth-flow routes for the longer upstream budget", () => {
    for (const [method, pathname] of [
      ["POST", "/api/auth/yogastore/login"],
      ["POST", "/api/auth/yogastore/register"],
      ["POST", "/api/auth/yogastore/password-reset/request"],
      ["POST", "/api/auth/yogastore/password-reset/confirm"],
      ["POST", "/api/auth/yogastore/mfa/verify"],
      ["POST", "/api/auth/yogastore/callback"],
    ] as const) {
      expect(policyFor(method, pathname)?.authFlow, `${method} ${pathname}`).toBe(true);
    }
    expect(policyFor("GET", "/api/auth/yogastore/config")?.authFlow).toBeUndefined();
    expect(policyFor("POST", "/api/analytics/track")?.authFlow).toBeUndefined();
  });
});
