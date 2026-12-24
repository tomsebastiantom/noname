import { normalizeStoreSlug } from "@noname/shared";

/**
 * The one method the route org helpers need from the tenant settings service. Structural on
 * purpose: routes (e.g. the LLM org API) depend on the slug lookup, not on the full documents port.
 */
export type StoreSlugResolver = {
  resolveStoreSlug(slug: string): Promise<string | null>;
};

/**
 * Reserved slug for the platform operator surface (`platform.localhost`).
 *
 * The console is **not** a tenant: it has no settings document, no layout of its own beside the admin one, and its
 * users belong to the platform org. Mapping the slug straight to `PLATFORM_ORG_ID` keeps that honest — before this,
 * reaching it required hand-inserting a `tenant_settings` row, which made a platform surface look like customer data.
 *
 * A tenant may never take this slug; `POST /api/platform/tenants` rejects it.
 */
export const PLATFORM_HOST_SLUG = "platform";

/** Resolve route param (store slug or raw org id when tenant settings unavailable). */
export async function resolveRouteOrgId(
  resolver: StoreSlugResolver | undefined,
  siteId: string,
): Promise<string | null> {
  // Without a resolver (tests only) the segment is used as-is; production always wires the
  // tenant settings service, so `:orgId` is a store slug (`platform` → the platform org).
  if (!resolver) return siteId.trim() || null;
  return resolveSiteIdToOrgId(resolver, siteId);
}

/** Resolve API path segment (store slug) to org id. */
export async function resolveSiteIdToOrgId(
  resolver: StoreSlugResolver,
  siteId: string,
): Promise<string | null> {
  const trimmed = siteId.trim();
  if (!trimmed) return null;

  const slug = normalizeStoreSlug(trimmed);
  if (slug === PLATFORM_HOST_SLUG) {
    return process.env.PLATFORM_ORG_ID?.trim() || null;
  }

  return resolver.resolveStoreSlug(slug);
}

/**
 * Whether the authenticated caller may act for the org a route resolved.
 *
 * Permission keys are platform-wide (`@noname/auth`: "same for every store"), and the target org comes from a path
 * segment, so a permission check alone let tenant A's admin point tenant B's login at an IdP they control. The
 * counter-example that proved the pattern existed was `release/platform-guard.ts`; this is the shared form of it.
 *
 * - **Platform operators** may act for any tenant: the platform org is the one place cross-tenant authority lives.
 * - **Everyone else** may act only for their own org, which is the org the edge attestation or JWT names.
 *
 * A caller with no authenticated org is refused: "unknown caller" is not "any tenant".
 */
export function actingOrgDecision(input: {
  callerOrgId: string;
  targetOrgId: string;
  platformOrgId?: string | null;
  permissions?: Iterable<string>;
}): "allow" | "cross_tenant_forbidden" {
  const target = input.targetOrgId.trim();
  const caller = input.callerOrgId.trim();
  if (!target || !caller) return "cross_tenant_forbidden";
  if (caller === target) return "allow";

  const platform = input.platformOrgId?.trim();
  if (platform && caller === platform) return "allow";

  return "cross_tenant_forbidden";
}
