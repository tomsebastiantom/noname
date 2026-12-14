import { tenantPath, tenantRouteTable } from "@noname/contracts";
import { authFlowLabels } from "@noname/layout-defaults";
import { storeSlugFromHost } from "@noname/shared";
import { apiFetchDataOptionalParsed } from "../lib/api";

let cached: { key: string; orgId: string } | null = null;

export function requireStoreSlug(): string {
  const slug = storeSlugFromHost(window.location.hostname);
  if (!slug) {
    throw new Error(authFlowLabels.addressNotStoreError);
  }
  return slug;
}

/** Resolve hostname subdomain to ZITADEL org id via store slug lookup. */
export async function resolveOrgIdFromHostname(hostname: string): Promise<string | null> {
  const sub = storeSlugFromHost(hostname);
  if (!sub) return null;

  if (cached?.key === sub) return cached.orgId;

  try {
    const resolved = await apiFetchDataOptionalParsed(
      tenantPath(tenantRouteTable.resolve, { slug: sub }),
      tenantRouteTable.resolve.response,
    );
    const orgId = resolved?.orgId ?? null;
    if (orgId) cached = { key: sub, orgId };
    return orgId;
  } catch {
    return null;
  }
}

export async function requireOrgId(): Promise<string> {
  const orgId = await resolveOrgIdFromHostname(window.location.hostname);
  if (!orgId) {
    throw new Error(authFlowLabels.addressNotStoreError);
  }
  return orgId;
}
