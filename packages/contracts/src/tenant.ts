import { z } from "zod";

/**
 * The tenant's public boot surface (CON-01): the slug→org resolution and the boot document the browser loads.
 *
 * Shapes transcribed from `TenantBootstrap`/`TenantManifest` (the client's `catalog-loader` already consumes this document) and from the resolve route, which answers either a
 * resolved tenant or the platform host. `private` is the tenant's own Module-Federation remote: published to the browser that must load it, so it belongs in the contract
 * rather than behind a cast.
 */

/** The signature the client verifies before registering a remote (EXT-02): a pack not signed by a trusted key is not loaded. */
export const catalogPackSignatureSchema = z.object({
  keyId: z.string(),
  value: z.string(),
});

/** The tenant's own component bundle, as `CatalogManifestRemote` defines it: a signed, hash-addressed remote. */
export const catalogRemoteSchema = z.object({
  name: z.string(),
  url: z.string(),
  hash: z.string(),
  version: z.union([z.number(), z.string()]),
  signature: catalogPackSignatureSchema.optional(),
});

export const tenantManifestSchema = z.object({
  platform: z.object({ version: z.string(), hash: z.string() }),
  extensions: z.array(z.string()),
  private: catalogRemoteSchema.optional(),
});

/** The boot document: the manifest plus the rotatable public key. Response-only — the key is never stored on the manifest. */
export const tenantBootstrapSchema = tenantManifestSchema.extend({
  publishableKey: z.string().nullable(),
});

/** Resolving a host to a tenant: the platform host answers `platform: true`, a tenant answers `orgId`/`slug`. */
export const tenantResolveSchema = z.object({
  orgId: z.string(),
  slug: z.string(),
  platform: z.boolean().optional(),
});

/**
 * The tenant's public identity — the slug that becomes its storefront hostname.
 *
 * `slug: null` is a real answer, not an error: an org can exist before it has ever claimed a site
 * (the settings document is created with `slug: null`), and the admin surface has to say that.
 */
export const siteDomainSchema = z.object({
  orgId: z.string(),
  slug: z.string().nullable(),
});

/**
 * The body the tenant admin surface sends. **Strict**, deliberately: the tenant-scoped route derives the
 * target org from the authenticated request, so an `orgId` in this body is not ignored — it is refused.
 * Strict is what makes "refused" visible at the contract boundary instead of a silently stripped field.
 */
export const siteDomainChangeSchema = z
  .object({
    slug: z.string().min(1).max(63),
  })
  .strict();

export const tenantRouteTable = {
  bootstrap: {
    method: "GET",
    path: "/api/tenants/:id/bootstrap",
    response: tenantBootstrapSchema,
  },
  resolve: { method: "GET", path: "/api/tenants/resolve/:slug", response: tenantResolveSchema },
  domain: { method: "GET", path: "/api/tenants/domain", response: siteDomainSchema },
  changeDomain: { method: "PUT", path: "/api/tenants/domain", response: siteDomainSchema },
} as const;

/**
 * The platform operator's override: the same read/change, addressed at another tenant.
 *
 * It is a **separate** route rather than a flag on the tenant route because the authority is different:
 * the tenant route can only ever act on the caller's own org, and this one requires a platform operator.
 */
export const platformTenantDomainRouteTable = {
  read: {
    method: "GET",
    path: "/api/platform/tenants/:orgId/domain",
    response: siteDomainSchema,
  },
  change: {
    method: "PUT",
    path: "/api/platform/tenants/:orgId/domain",
    response: siteDomainSchema,
  },
} as const;

/**
 * The edge's slug-cache invalidation, called by the API when a site's slug changes.
 *
 * The caller names **slugs**, never cache keys: the edge owns `slug:<slug>` (`workers/src/cache.ts`),
 * so the key format cannot drift between the process that writes the entry and the process that
 * invalidates it. `purged` is the list of keys actually deleted, which is what the caller records.
 */
export const slugCachePurgeRequestSchema = z.object({
  slugs: z.array(z.string().min(1).max(63)).min(1).max(10),
});

export const slugCachePurgeSchema = z.object({
  purged: z.array(z.string()),
});

export const slugCachePurgeRoute = {
  method: "POST",
  path: "/internal/cache/slug-invalidate",
} as const;

/**
 * The identity the API signs as when it invalidates the edge cache.
 *
 * Distinct and non-empty on purpose: the edge accepts only this exact org/user pair (plus a `role`
 * that is the body digest), so a captured edge→origin user signature — which names a real org and
 * user — cannot be replayed into a cache purge. The values are signed; they are not a secret.
 */
export const slugCachePurgeServiceIdentity = { orgId: "internal", userId: "api" } as const;

/** Fill a tenant path's parameters, encoding each. */
export function tenantPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TenantBootstrapDto = z.infer<typeof tenantBootstrapSchema>;
export type TenantResolveDto = z.infer<typeof tenantResolveSchema>;
export type SiteDomainDto = z.infer<typeof siteDomainSchema>;
export type SiteDomainChangeBody = z.infer<typeof siteDomainChangeSchema>;
export type SlugCachePurgeResult = z.infer<typeof slugCachePurgeSchema>;
