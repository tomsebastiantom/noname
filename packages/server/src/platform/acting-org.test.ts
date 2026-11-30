import { describe, expect, it } from "vitest";
import { actingOrgDecision } from "./site-id";

/**
 * SRV-ID-01: a permission is platform-wide and the target org comes from a URL segment; nothing joined them, so tenant
 * A's admin could point tenant B's login at an IdP A controls.
 */
describe("acting-org decision", () => {
  it("allows the caller's own org", () => {
    expect(actingOrgDecision({ callerOrgId: "org-a", targetOrgId: "org-a" })).toBe("allow");
  });

  it("refuses another tenant", () => {
    expect(actingOrgDecision({ callerOrgId: "org-a", targetOrgId: "org-b" })).toBe(
      "cross_tenant_forbidden",
    );
  });

  it("lets the platform operator act for any tenant", () => {
    expect(
      actingOrgDecision({
        callerOrgId: "platform",
        targetOrgId: "org-b",
        platformOrgId: "platform",
      }),
    ).toBe("allow");
  });

  it("does not treat a tenant as the platform because it claims the slug", () => {
    // The platform check compares org ids, not names: a tenant whose id merely looks similar is still a tenant.
    expect(
      actingOrgDecision({
        callerOrgId: "org-platform",
        targetOrgId: "org-b",
        platformOrgId: "platform",
      }),
    ).toBe("cross_tenant_forbidden");
  });

  it("refuses an unauthenticated caller rather than defaulting to the target", () => {
    expect(actingOrgDecision({ callerOrgId: "", targetOrgId: "org-b" })).toBe(
      "cross_tenant_forbidden",
    );
  });
});
