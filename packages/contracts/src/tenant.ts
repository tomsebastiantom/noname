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

export const tenantRouteTable = {
  bootstrap: {
    method: "GET",
    path: "/api/tenants/:id/bootstrap",
    response: tenantBootstrapSchema,
  },
  resolve: { method: "GET", path: "/api/tenants/resolve/:slug", response: tenantResolveSchema },
} as const;

/** Fill a tenant path's parameters, encoding each. */
export function tenantPath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}

export type TenantBootstrapDto = z.infer<typeof tenantBootstrapSchema>;
export type TenantResolveDto = z.infer<typeof tenantResolveSchema>;
