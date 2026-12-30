import { registerFlagCacheInvalidation } from "./cache-invalidation";
import { createFlagRoutes } from "./http/api";
import { registerFlagListeners } from "./http/listeners";
import type { FlagStorage } from "./ports";
import { createFlagService } from "./service";

export interface FlagDomainDeps {
  /** Built by the composition root (`bootstrap.ts`); the domain never constructs its adapter. */
  storage: FlagStorage;
  resolvePreviewAudienceKeys?: (orgId: string, accountId: string) => Promise<string[]>;
}

export function createFlagDomain(deps: FlagDomainDeps) {
  const service = createFlagService(deps.storage);
  const routes = createFlagRoutes(service, {
    ...(deps.resolvePreviewAudienceKeys
      ? { resolvePreviewAudienceKeys: deps.resolvePreviewAudienceKeys }
      : {}),
  });

  registerFlagCacheInvalidation(service.invalidateServingFlags);
  registerFlagListeners();

  return { storage: deps.storage, service, routes };
}
