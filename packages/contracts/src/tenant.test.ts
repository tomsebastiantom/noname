import { describe, expect, it } from "vitest";
import {
  platformTenantDomainRouteTable,
  siteDomainChangeSchema,
  siteDomainSchema,
  slugCachePurgeRequestSchema,
  slugCachePurgeRoute,
  slugCachePurgeSchema,
  tenantRouteTable,
} from "./tenant";

/**
 * Signatures from CON-01: the site-domain shapes and the edge cache-invalidation request cross a process
 * boundary (browser→API and API→edge), so they are pinned here rather than restated at either end.
 */
describe("site domain wire shapes", () => {
  it("pins the tenant and platform routes", () => {
    expect(tenantRouteTable.domain).toMatchObject({
      method: "GET",
      path: "/api/tenants/domain",
    });
    expect(tenantRouteTable.changeDomain).toMatchObject({
      method: "PUT",
      path: "/api/tenants/domain",
    });
    expect(platformTenantDomainRouteTable.change).toMatchObject({
      method: "PUT",
      path: "/api/platform/tenants/:orgId/domain",
    });
    expect(slugCachePurgeRoute).toMatchObject({
      method: "POST",
      path: "/internal/cache/slug-invalidate",
    });
  });

  it("accepts an org that has no site yet, and rejects a missing slug field", () => {
    expect(siteDomainSchema.parse({ orgId: "org-1", slug: null })).toEqual({
      orgId: "org-1",
      slug: null,
    });
    expect(siteDomainSchema.safeParse({ orgId: "org-1" }).success).toBe(false);
  });

  it("refuses an orgId in the tenant change body instead of silently ignoring it", () => {
    expect(siteDomainChangeSchema.parse({ slug: "new-site" })).toEqual({ slug: "new-site" });
    // The tenant route derives the target from the authenticated request; a body that names another
    // org is how a cross-tenant write would be smuggled in.
    const smuggled = siteDomainChangeSchema.safeParse({ slug: "new-site", orgId: "org-2" });
    expect(smuggled.success).toBe(false);
  });

  it("bounds the purge request and its answer", () => {
    expect(slugCachePurgeRequestSchema.safeParse({ slugs: [] }).success).toBe(false);
    expect(slugCachePurgeRequestSchema.safeParse({ slugs: ["a", "b"] }).success).toBe(true);
    expect(slugCachePurgeSchema.parse({ purged: ["slug:a", "slug:b"] })).toEqual({
      purged: ["slug:a", "slug:b"],
    });
  });
});
