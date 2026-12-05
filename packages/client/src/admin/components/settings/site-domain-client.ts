import {
  platformTenantDomainRouteTable,
  type SiteDomainDto,
  siteDomainChangeSchema,
  siteDomainSchema,
  tenantPath,
  tenantRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../../../lib/api";

/**
 * The admin side of G1's site-identity surface.
 *
 * Every answer is parsed at the wire (`apiFetchDataParsed` + the contract's schema), not cast: a server
 * that stopped sending `slug` must fail here, in the admin panel, rather than render an empty input the
 * operator would then overwrite with an empty save.
 *
 * The request body is built through `siteDomainChangeSchema` too. That schema is `.strict()`, which is
 * the client-side half of the cross-tenant guard: this surface has no way to put an `orgId` on the wire,
 * and the server refuses one anyway.
 */

export async function loadSiteDomain(): Promise<SiteDomainDto> {
  return apiFetchDataParsed(tenantRouteTable.domain.path, siteDomainSchema);
}

export async function saveSiteDomain(slug: string): Promise<SiteDomainDto> {
  return apiFetchDataParsed(
    tenantRouteTable.changeDomain.path,
    siteDomainSchema,
    putInit(siteDomainChangeSchema.parse({ slug })),
  );
}

/** The platform operator's override: read the named tenant's current public slug. */
export async function loadTenantSiteDomain(orgId: string): Promise<SiteDomainDto> {
  return apiFetchDataParsed(
    tenantPath(platformTenantDomainRouteTable.read, { orgId }),
    siteDomainSchema,
  );
}

/** The platform operator's override: rename the named tenant. */
export async function saveTenantSiteDomain(orgId: string, slug: string): Promise<SiteDomainDto> {
  return apiFetchDataParsed(
    tenantPath(platformTenantDomainRouteTable.change, { orgId }),
    siteDomainSchema,
    putInit(siteDomainChangeSchema.parse({ slug })),
  );
}

function putInit(body: unknown): RequestInit {
  return {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}
