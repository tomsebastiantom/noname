import type { DocumentsRouteDeps } from "../domains/documents/deps";
import type { SiteDomainService } from "../domains/tenant/site-domain";
import { ServiceUnavailableError } from "../kernel/errors/domain-error";

/**
 * Late-bound site-domain adapters for the documents mount and provisioning invite links.
 *
 * `bootstrap.ts` builds the documents domain before the site-domain service (the service needs the
 * settings service the documents mount creates); these closures resolve it at call time and fail
 * loudly if used before composition has wired it.
 */
type SiteDomainDeps = NonNullable<DocumentsRouteDeps["siteDomain"]>;

function requireSiteDomain(getSiteDomain: () => SiteDomainService | undefined): SiteDomainService {
  const domain = getSiteDomain();
  if (!domain)
    throw new ServiceUnavailableError("site domain was used before composition wired it");
  return domain;
}

export function createSiteDomainRouteDeps(
  getSiteDomain: () => SiteDomainService | undefined,
): SiteDomainDeps {
  return {
    async change(input) {
      return requireSiteDomain(getSiteDomain).change(input);
    },
    /**
     * Locale initial-set/repair claims only what the directory already holds; the service refuses a
     * mismatch/absent row. `actorOrgId` is self for the tenant path (platform ignores it).
     */
    async claim(input) {
      const changed = await requireSiteDomain(getSiteDomain).claim({
        orgId: input.orgId,
        actorOrgId: input.orgId,
        slug: input.slug,
        actorId: input.actor.actorId,
        actorType: input.actor.actorType,
        via: input.actor.via,
        ...(input.patch ? { patch: input.patch } : {}),
      });
      return { settings: changed.settings };
    },
  };
}

/** Provisioning invite-time resolver: the live settings slug (renames do not update record.slug). */
export function createCurrentSlugResolver(
  getSiteDomain: () => SiteDomainService | undefined,
): (orgId: string) => Promise<string | null> {
  return async (orgId) => {
    const domain = getSiteDomain();
    return domain ? (await domain.read(orgId)).slug : null;
  };
}
