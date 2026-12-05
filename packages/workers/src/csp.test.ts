import { describe, expect, it } from "vitest";
import { storefrontCsp } from "./csp";

/**
 * CLI-03: the storefront HTML had no CSP. These cases pin the directives that carry the security value and the two allowances that would silently break the app if
 * dropped — the issuer for sign-in, and inline styles for spec-driven layout.
 */
describe("storefront CSP", () => {
  it("forbids inline script and objects", () => {
    const csp = storefrontCsp();

    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("base-uri 'self'");
  });

  it("allows only the form page's own origin to frame it, and nothing by default", () => {
    expect(storefrontCsp()).toContain("frame-ancestors 'none'");
    expect(storefrontCsp({ frameAncestors: ["'self'"] })).toContain("frame-ancestors 'self'");
  });

  it("allows the identity issuer to be contacted, or sign-in breaks", () => {
    const csp = storefrontCsp({ issuer: "http://localhost:8080" });

    expect(csp).toContain("connect-src 'self' http://localhost:8080");
    expect(csp).toContain("form-action 'self' http://localhost:8080");
  });

  it("reduces the issuer to an origin, so a path-bearing URL cannot widen the policy", () => {
    const csp = storefrontCsp({ issuer: "https://id.example.com/oauth/v2/authorize?x=1" });

    expect(csp).toContain("connect-src 'self' https://id.example.com");
    expect(csp).not.toContain("oauth/v2");
  });

  it("still produces a usable policy when the issuer is absent or malformed", () => {
    expect(storefrontCsp({ issuer: null })).toContain("connect-src 'self'");
    expect(storefrontCsp({ issuer: "not a url" })).toContain("connect-src 'self'");
  });

  it("keeps the style allowance the renderer needs", () => {
    // Spec-driven layout sets style attributes; without 'unsafe-inline' every page renders unstyled.
    expect(storefrontCsp()).toContain("style-src 'self' 'unsafe-inline'");
  });
});
