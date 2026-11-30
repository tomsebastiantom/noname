import { describe, expect, it } from "vitest";
import { resolveSeedIdentity } from "./identity";

/**
 * SEED-06: `API_BASE` was declared in four modules, the demo slug in four more, and the org id in two — changing the demo
 * store meant editing files with no compiler help.
 */
describe("seed identity", () => {
  it("takes the values from the environment", () => {
    expect(
      resolveSeedIdentity({
        API_BASE: "http://api.test:4000",
        DEMO_STORE_SLUG: "acme",
        ZITADEL_DEMO_ORG_ID: "org-9",
      }),
    ).toEqual({ apiBase: "http://api.test:4000", storeSlug: "acme", orgId: "org-9" });
  });

  it("falls back to the local defaults and trims what it reads", () => {
    expect(resolveSeedIdentity({ API_BASE: "  ", DEMO_STORE_SLUG: " acme " })).toEqual({
      apiBase: "http://127.0.0.1:3100",
      storeSlug: "acme",
      orgId: "",
    });
  });

  it("leaves the org empty rather than inventing one", () => {
    // An empty org is what makes the profile stop with "run: pnpm init:zitadel"; a placeholder would seed the wrong org.
    expect(resolveSeedIdentity({}).orgId).toBe("");
  });
});
