import { createActivityTypeRegistry } from "./activity-registry";
import { createAudienceDefinitionRoutes } from "./http/routes/definitions";
import type { ActivityTypeRegistry, AudienceEnabledLocalesReader, AudienceStorage } from "./ports";
import { createAudienceService } from "./service";

export interface AudienceDomainDeps {
  /** Built by the composition root (`bootstrap.ts`). */
  storage: AudienceStorage;
  activityTypes?: ActivityTypeRegistry;
  /** The tenant's enabled site locales, owned by the documents locale registry. */
  readEnabledLocales: AudienceEnabledLocalesReader;
}

export function createAudienceDomain(deps: AudienceDomainDeps) {
  const storage = deps.storage;
  const activityTypes = deps.activityTypes ?? createActivityTypeRegistry();
  const service = createAudienceService(storage, activityTypes, {
    readEnabledLocales: deps.readEnabledLocales,
  });
  const routes = createAudienceDefinitionRoutes(service);
  return { storage, service, routes, activityTypes };
}
